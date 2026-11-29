import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { executeVerifyEmail } from '#app/handlers/verify-email.ts'
import { verifyEmailToken } from '#app/email-verification.ts'
import { buildEmailVerificationUrl } from '#worker/identity/email-verification-tokens.ts'
import { sendFounderWelcomeEmail } from '#app/founder-welcome-email.ts'
import { openVerifiedNoMcpCampaignEvent } from '#app/user-usage-campaign-emails.ts'
import { scheduleKitSubscriberSync } from '#worker/kit/subscriber-sync.ts'
import { onEmailVerified } from '#worker/identity/email-verified.ts'
import { auditEventSummaries } from '#worker/test-support/audit-log-spy.ts'

const waitUntilImpl = vi.hoisted(() => vi.fn())

vi.mock('cloudflare:workers', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>()
	return {
		...actual,
		waitUntil: (promise: Promise<unknown>) => {
			waitUntilImpl(promise)
			void Promise.resolve(promise).catch(() => {})
		},
	}
})

vi.mock('#worker/newsletter/consent-outbox.ts', () => ({
	recordMarketingVerifiedAccount: vi.fn(() =>
		Effect.tryPromise({
			try: async () => {},
			catch: (error) => error as never,
		}),
	),
}))

vi.mock('#app/email-verification.ts', () => ({
	verifyEmailToken: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
}))

vi.mock('#app/founder-welcome-email.ts', () => ({
	sendFounderWelcomeEmail: vi.fn(() =>
		Effect.tryPromise({
			try: async () => true,
			catch: (error) => error as never,
		}),
	),
}))

vi.mock('#app/user-usage-campaign-emails.ts', () => ({
	openVerifiedNoMcpCampaignEvent: vi.fn(() =>
		Effect.tryPromise({
			try: async () => true,
			catch: (error) => error as never,
		}),
	),
}))

vi.mock('#worker/kit/subscriber-sync.ts', () => ({
	scheduleKitSubscriberSync: vi.fn(),
}))

vi.mock('#worker/identity/email-verified.ts', () => ({
	onEmailVerified: vi.fn(() =>
		Effect.tryPromise({
			try: async () => {},
			catch: (error) => error as never,
		}),
	),
}))

test('verify-email handler wires success CTA from redirectTo and rejects open redirects', async () => {
	waitUntilImpl.mockClear()
	vi.mocked(sendFounderWelcomeEmail).mockClear()
	vi.mocked(verifyEmailToken).mockReturnValue(
		Effect.succeed({
			ok: true,
			userId: 1,
			email: 'verified@example.com',
			stableUserId: ownerIdFromStored('user_verified'),
			newlyVerified: false,
		}),
	)
	const env = {
		APP_DB: {} as D1Database,
	} as Env

	const oauthResume = '/oauth/authorize?client_id=demo'
	const oauthResponse = await runEdge(
		executeVerifyEmail({
			request: new Request('https://example.com/_serverFn/verify'),
			env,
			token: 'ok',
			redirectTo: oauthResume,
		}),
	)
	expect(oauthResponse).toMatchObject({
		ok: true,
		kind: 'email_verify',
		title: 'Email verified',
		message: expect.stringMatching(/Continue authorization/),
		ctaHref: oauthResume,
		ctaLabel: 'Continue authorization',
	})

	const maliciousResponse = await runEdge(
		executeVerifyEmail({
			request: new Request('https://example.com/_serverFn/verify'),
			env,
			token: 'ok',
			redirectTo: 'https://evil.example',
		}),
	)
	expect(maliciousResponse).toMatchObject({
		ok: true,
		kind: 'email_verify',
		title: 'Email verified',
		message: expect.stringMatching(/Continue onboarding/),
		ctaHref: '/onboarding',
		ctaLabel: 'Continue to onboarding',
	})
	expect(auditEventSummaries()).toEqual([
		'email_verify:success',
		'email_verify:success',
	])

	expect(sendFounderWelcomeEmail).not.toHaveBeenCalled()
	expect(openVerifiedNoMcpCampaignEvent).not.toHaveBeenCalled()
	expect(waitUntilImpl).not.toHaveBeenCalled()
	expect(scheduleKitSubscriberSync).not.toHaveBeenCalled()
	expect(onEmailVerified).not.toHaveBeenCalled()
})

test('signup verification resumes the original package-app authorization request', async () => {
	const authorizeResume =
		'/oauth/authorize?client_id=demo&state=signup-state&code_challenge=challenge&code_challenge_method=S256'
	const verificationUrl = buildEmailVerificationUrl({
		appBaseUrl: 'https://example.com',
		token: 'signup-verification-token',
		redirectTo: authorizeResume,
	})
	vi.mocked(verifyEmailToken).mockReturnValue(
		Effect.succeed({
			ok: true,
			userId: 1,
			email: 'verified@example.com',
			stableUserId: ownerIdFromStored('user_verified'),
			newlyVerified: false,
		}),
	)
	const response = await runEdge(
		executeVerifyEmail({
			request: new Request(verificationUrl),
			env: { APP_DB: {} as D1Database } as Env,
			token: verificationUrl.searchParams.get('token'),
			redirectTo: verificationUrl.searchParams.get('redirectTo'),
		}),
	)
	expect(response).toMatchObject({
		ok: true,
		title: 'Email verified',
		message: expect.stringMatching(/Continue authorization/),
		ctaHref: authorizeResume,
		ctaLabel: 'Continue authorization',
	})
})

test('verify-email sends the founder welcome now and defers the connect-agent tip to the campaign sweep, only on newly verified accounts', async () => {
	waitUntilImpl.mockClear()
	vi.mocked(sendFounderWelcomeEmail).mockClear()
	let releaseSend: (sent: boolean) => void = () => {}
	const sendGate = new Promise<boolean>((resolve) => {
		releaseSend = resolve
	})
	vi.mocked(sendFounderWelcomeEmail).mockReturnValueOnce(
		Effect.promise(() => sendGate),
	)
	vi.mocked(verifyEmailToken).mockReturnValue(
		Effect.succeed({
			ok: true,
			userId: 1,
			email: 'verified@example.com',
			stableUserId: ownerIdFromStored('user_verified'),
			newlyVerified: true,
		}),
	)
	const env = {
		APP_DB: {} as D1Database,
	} as Env
	const handled = runEdge(
		executeVerifyEmail({
			request: new Request('https://example.com/verify-email?token=ok'),
			env,
			token: 'ok',
		}),
	)
	const response = await Promise.race([
		handled,
		new Promise<Effect.Success<ReturnType<typeof executeVerifyEmail>>>(
			(_, reject) => {
				setTimeout(
					() =>
						reject(new Error('verify page waited on the founder welcome send')),
					1_000,
				)
			},
		),
	])
	expect(response.ok).toBe(true)
	expect(sendFounderWelcomeEmail).toHaveBeenCalledTimes(1)
	expect(sendFounderWelcomeEmail).toHaveBeenCalledWith({
		env: expect.anything(),
		email: 'verified@example.com',
		stableUserId: ownerIdFromStored('user_verified'),
		requestUrl: 'https://example.com/verify-email?token=ok',
	})
	expect(openVerifiedNoMcpCampaignEvent).toHaveBeenCalledWith({
		env: expect.anything(),
		userId: ownerIdFromStored('user_verified'),
	})
	const waited = waitUntilImpl.mock.calls.map(
		(call) => call[0] as Promise<unknown>,
	)
	expect(waited.length).toBeGreaterThan(0)
	const settled = await Promise.all(
		waited.map(async (promise) => {
			let done = false
			void promise.finally(() => {
				done = true
			})
			await Promise.resolve()
			return done
		}),
	)
	expect(settled).toContain(false)
	releaseSend(true)
	await Promise.all(waited)
	expect(scheduleKitSubscriberSync).toHaveBeenCalledWith({
		env: expect.anything(),
		email: 'verified@example.com',
		stableUserId: ownerIdFromStored('user_verified'),
	})
	expect(onEmailVerified).toHaveBeenCalledWith({
		env: expect.anything(),
		stableUserId: ownerIdFromStored('user_verified'),
	})
})
