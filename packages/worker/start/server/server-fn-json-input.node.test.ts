import { expect, test, vi } from 'vitest'
import type { ZodType } from 'zod'

const validators = vi.hoisted(() => new Map<unknown, ZodType>())
vi.mock('@tanstack/react-start', () => ({
	createServerFn: () => {
		let schema: ZodType
		const builder = {
			validator(value: ZodType) {
				schema = value
				return builder
			},
			handler() {
				const fn = () => undefined
				validators.set(fn, schema)
				return fn
			},
		}
		return builder
	},
}))

import * as authMutations from './auth-mutations.ts'
import { serverFnJsonRecord } from './server-fn-json-input.ts'

const serverFnProxy = Object.assign(() => undefined, {
	functionId: '0'.repeat(64),
})
const withThen = (value: unknown, rest: Record<string, unknown> = {}) =>
	Object.fromEntries([...Object.entries(rest), ['then', value]])

test('json record input rejects callable, promise and non-plain values at any depth', () => {
	for (const value of [
		withThen(serverFnProxy),
		{ nested: withThen(serverFnProxy) },
		{ list: [serverFnProxy] },
		{ pending: Promise.resolve(1) },
		{ map: new Map() },
		{ when: new Date() },
		Promise.resolve({}),
		serverFnProxy,
	]) {
		expect(serverFnJsonRecord.safeParse(value).success).toBe(false)
	}
})

test('json record input keeps plain form and WebAuthn payloads', () => {
	const input = withThen('not callable', {
		email: 'member@kody.test',
		remember: true,
		missing: undefined,
		response: {
			id: 'credential',
			response: { transports: ['internal'], clientDataJSON: 'abc' },
			clientExtensionResults: {},
			authenticatorAttachment: null,
			counter: 1,
		},
	})
	expect(serverFnJsonRecord.parse(input)).toEqual(input)
})

test('every auth record server function refuses a server-function thenable', () => {
	const recordFunctions = Object.entries(authMutations).filter(
		([, fn]) => validators.get(fn) === serverFnJsonRecord,
	)
	expect(recordFunctions.map(([name]) => name).sort()).toEqual(
		[
			'authenticateWebsite',
			'checkWebsiteUsernameAvailability',
			'completeOauthPendingSignup',
			'confirmWebsitePasswordReset',
			'leaveAccountRecovery',
			'requestWebsiteEmailChange',
			'requestWebsiteEmailRelease',
			'requestWebsitePasswordReset',
			'resendWebsiteVerification',
			'restoreDeletedAccount',
			'verifyWebsiteTwoFactor',
			'webauthnAuthenticationOptions',
			'webauthnAuthenticationVerify',
			'webauthnRegistrationOptions',
			'webauthnRegistrationVerify',
		].sort(),
	)
	for (const [, fn] of recordFunctions) {
		expect(validators.get(fn)?.safeParse(withThen(serverFnProxy)).success).toBe(
			false,
		)
	}
})
