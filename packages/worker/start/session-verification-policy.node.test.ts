import { expect, test } from 'vitest'
import {
	requiresSessionVerification,
	type SessionVerificationPolicy,
} from './session-verification-policy.ts'
const match = (policy?: SessionVerificationPolicy) => ({
	staticData: { sessionVerification: policy },
})
test('new and unknown routes require verification and cannot inherit a public parent exemption', () => {
	expect(requiresSessionVerification([])).toBe(true)
	expect(requiresSessionVerification([match()])).toBe(true)
	expect(requiresSessionVerification([match('public'), match()])).toBe(true)
	expect(
		requiresSessionVerification([{ ...match('public'), globalNotFound: true }]),
	).toBe(true)
	expect(
		requiresSessionVerification([match('public'), match('required')]),
	).toBe(true)
})
test('a route can explicitly identify public content without matching its URL again', () => {
	expect(requiresSessionVerification([match(), match('public')])).toBe(false)
})
test('a page that authorizes its data skips the extra browser check only for its own route', () => {
	expect(
		requiresSessionVerification([match('required'), match('page-data')]),
	).toBe(false)
	expect(requiresSessionVerification([match('page-data'), match()])).toBe(true)
})
