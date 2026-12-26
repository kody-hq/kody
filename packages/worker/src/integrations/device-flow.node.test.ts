import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { sealPlatformSecret } from '#worker/secrets/crypto.ts'
import {
	completeDevicePendingSession,
	consumeDevicePendingSession,
	loadDevicePendingSession,
	pollDeviceAuthorization,
	startDeviceAuthorization,
	storeDevicePendingSession,
} from './device-flow.ts'

function createSqliteEnv() {
	const { kv } = createMemoryKvNamespace()
	const sqlite = new DatabaseSync(':memory:')
	return {
		OAUTH_KV: kv,
		APP_DB: createD1FromSqlite(sqlite),
		SECRET_STORE_KEY: 'device-flow-test-secret-store-key',
	} as Pick<Env, 'OAUTH_KV' | 'APP_DB' | 'SECRET_STORE_KEY'>
}

const baseStart = {
	userId: 'user-device-1',
	deviceAuthorizationUrl: 'https://auth.example.com/device',
	tokenUrl: 'https://auth.example.com/token',
	apiBaseUrl: 'https://api.example.com',
	authorizeUrl: null as string | null,
	clientId: 'client-1',
	clientSecret: null as string | null,
	scopes: ['read'],
	scopeSeparator: ' ' as string | null,
	extraAuthorizeParams: {} as Record<string, string>,
	allowedHosts: ['auth.example.com', 'api.example.com'],
	provider: 'example-device',
	platformAppSlug: null as string | null,
	usePkce: null as boolean | null,
	tokenExchangeStyle: null,
}

function jsonResponse(body: unknown, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' },
	})
}

test('startDeviceAuthorization rejects redirects so client_secret is not resent', async () => {
	const env = createSqliteEnv()
	const fetchImpl = vi.fn(
		async () =>
			new Response(null, {
				status: 307,
				headers: { Location: 'http://evil.example/device' },
			}),
	)
	const started = await startDeviceAuthorization({
		env,
		...baseStart,
		clientSecret: 'device-client-secret',
		fetchImpl,
	})
	expect(started).toEqual({
		ok: false,
		error:
			'Device authorization endpoint returned a redirect; credential-bearing requests do not follow redirects.',
		status: 502,
	})
	expect(fetchImpl).toHaveBeenCalledWith(
		baseStart.deviceAuthorizationUrl,
		expect.objectContaining({ redirect: 'manual' }),
	)
})

test('startDeviceAuthorization rejects non-loopback http device and token URLs', async () => {
	const env = createSqliteEnv()
	const fetchImpl = vi.fn()
	const rejectedDevice = await startDeviceAuthorization({
		env,
		...baseStart,
		deviceAuthorizationUrl: 'http://auth.example.com/device',
		fetchImpl,
	})
	expect(rejectedDevice).toEqual({
		ok: false,
		error:
			'Device authorization URL must use https (http is only allowed for localhost).',
		status: 400,
	})
	const rejectedToken = await startDeviceAuthorization({
		env,
		...baseStart,
		tokenUrl: 'http://auth.example.com/token',
		fetchImpl,
	})
	expect(rejectedToken).toEqual({
		ok: false,
		error: 'Token URL must use https (http is only allowed for localhost).',
		status: 400,
	})
	expect(fetchImpl).not.toHaveBeenCalled()
})

test('startDeviceAuthorization allows loopback http for local mocks', async () => {
	const env = createSqliteEnv()
	const fetchImpl = vi.fn(async () =>
		jsonResponse({
			device_code: 'secret-device-code',
			user_code: 'ABCD-EFGH',
			verification_uri: 'http://localhost:8787/verify',
			expires_in: 600,
			interval: 5,
		}),
	)
	const started = await startDeviceAuthorization({
		env,
		...baseStart,
		deviceAuthorizationUrl: 'http://localhost:8787/device',
		tokenUrl: 'http://127.0.0.1:8787/token',
		allowedHosts: ['localhost', '127.0.0.1', 'api.example.com'],
		fetchImpl,
	})
	expect(started.ok).toBe(true)
	expect(fetchImpl).toHaveBeenCalledOnce()
})

test('startDeviceAuthorization stores session and returns user-facing fields without device_code', async () => {
	const env = createSqliteEnv()
	const fetchImpl = vi.fn(async () =>
		jsonResponse({
			device_code: 'secret-device-code',
			user_code: 'ABCD-EFGH',
			verification_uri: 'https://auth.example.com/verify',
			verification_uri_complete:
				'https://auth.example.com/verify?user_code=ABCD-EFGH',
			expires_in: 600,
			interval: 5,
		}),
	)
	const started = await startDeviceAuthorization({
		env,
		...baseStart,
		fetchImpl,
	})
	expect(started.ok).toBe(true)
	if (!started.ok) return
	expect(started.userCode).toBe('ABCD-EFGH')
	expect(started.verificationUri).toBe('https://auth.example.com/verify')
	expect(started.interval).toBe(5)
	expect(JSON.stringify(started)).not.toContain('secret-device-code')
	expect(fetchImpl).toHaveBeenCalledOnce()
})

test('startDeviceAuthorization keeps a website live-replace guard for completion', async () => {
	const env = createSqliteEnv()
	const fetchImpl = vi.fn(async () =>
		jsonResponse({
			device_code: 'guarded-device-code',
			user_code: 'WXYZ-1234',
			verification_uri: 'https://auth.example.com/verify',
			expires_in: 600,
			interval: 5,
		}),
	)
	const guarded = await startDeviceAuthorization({
		env,
		...baseStart,
		liveConnectionGuard: { confirmed: false },
		fetchImpl,
	})
	const unguarded = await startDeviceAuthorization({
		env,
		...baseStart,
		fetchImpl,
	})
	if (!guarded.ok || !unguarded.ok) throw new Error('start failed')
	const load = (sessionId: string) =>
		loadDevicePendingSession({ env, userId: baseStart.userId, sessionId })
	expect((await load(guarded.sessionId))?.liveConnectionGuard).toEqual({
		confirmed: false,
	})
	expect((await load(unguarded.sessionId))?.liveConnectionGuard).toBeUndefined()
})

test('pollDeviceAuthorization walks pending, slow_down (+5s), and success', async () => {
	const env = createSqliteEnv()
	const fetchImpl = vi
		.fn()
		.mockResolvedValueOnce(
			jsonResponse({
				device_code: 'dc-1',
				user_code: 'CODE-0001',
				verification_uri: 'https://auth.example.com/verify',
				expires_in: 600,
				interval: 5,
			}),
		)
		.mockResolvedValueOnce(
			jsonResponse({ error: 'authorization_pending' }, 400),
		)
		.mockResolvedValueOnce(jsonResponse({ error: 'slow_down' }, 400))
		.mockResolvedValueOnce(
			jsonResponse({
				access_token: 'at-1',
				refresh_token: 'rt-1',
				token_type: 'bearer',
				expires_in: 3600,
			}),
		)

	const started = await startDeviceAuthorization({
		env,
		...baseStart,
		fetchImpl,
	})
	expect(started.ok).toBe(true)
	if (!started.ok) return

	const pending = await pollDeviceAuthorization({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
		fetchImpl,
		nowMs: Date.now() + 10_000,
	})
	expect(pending.ok).toBe(true)
	if (!pending.ok) return
	expect(pending.status).toBe('authorization_pending')
	if (pending.status !== 'authorization_pending') return
	expect(pending.interval).toBe(5)

	const slowed = await pollDeviceAuthorization({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
		fetchImpl,
		nowMs: Date.now() + 60_000,
	})
	expect(slowed.ok).toBe(true)
	if (!slowed.ok) return
	expect(slowed.status).toBe('slow_down')
	if (slowed.status !== 'slow_down') return
	expect(slowed.interval).toBe(10)

	const enforced = await pollDeviceAuthorization({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
		fetchImpl,
		nowMs: Date.now() + 60_000,
	})
	expect(enforced.ok).toBe(true)
	if (!enforced.ok) return
	expect(enforced.status).toBe('authorization_pending')
	if (enforced.status !== 'authorization_pending') return
	// Interval gate: no extra provider call while nextPollAtMs is in the future.
	expect(fetchImpl).toHaveBeenCalledTimes(3)

	const approved = await pollDeviceAuthorization({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
		fetchImpl,
		nowMs: Date.now() + 120_000,
	})
	expect(approved.ok).toBe(true)
	if (!approved.ok) return
	expect(approved.status).toBe('approved')
	if (approved.status !== 'approved') return
	expect(approved.tokenPayload.access_token).toBe('at-1')
	expect(JSON.stringify(approved)).not.toContain('dc-1')
	// Tokens stay in KV until consume so persist can retry.
	const stored = await loadDevicePendingSession({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
	})
	expect(stored?.approvedTokenPayload?.access_token).toBe('at-1')
	expect(fetchImpl).toHaveBeenCalledTimes(4)

	const cached = await pollDeviceAuthorization({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
		fetchImpl,
		nowMs: Date.now() + 180_000,
	})
	expect(cached.ok).toBe(true)
	if (!cached.ok) return
	expect(cached.status).toBe('approved')
	if (cached.status !== 'approved') return
	expect(cached.tokenPayload.access_token).toBe('at-1')
	// Cached approve must not re-hit the provider with device_code.
	expect(fetchImpl).toHaveBeenCalledTimes(4)

	await completeDevicePendingSession({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
		completion: {
			refreshTokenSaved: true,
			allowedHosts: ['api.example.com'],
			hostApprovalLinks: [],
			integrationName: 'example-device',
			nextSteps: { service: 'example-device' },
		},
	})
	const completed = await loadDevicePendingSession({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
	})
	expect(completed?.completion?.integrationName).toBe('example-device')
	expect(completed?.deviceCode).toBe('')
	expect(completed?.clientSecret).toBeNull()
	expect(completed?.approvedTokenPayload).toBeNull()
	// Raw poll after completion is invalid; connect-layer reads the receipt.
	const afterComplete = await pollDeviceAuthorization({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
		fetchImpl,
		nowMs: Date.now() + 200_000,
	})
	expect(afterComplete.ok).toBe(false)
	if (afterComplete.ok) return
	expect(afterComplete.status).toBe('invalid_session')

	await consumeDevicePendingSession({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
	})
	expect(
		await loadDevicePendingSession({
			env,
			userId: baseStart.userId,
			sessionId: started.sessionId,
		}),
	).toBeNull()
})

test('completeDevicePendingSession keeps a receipt after provider expiry', async () => {
	const env = createSqliteEnv()
	const fetchImpl = vi.fn(async () =>
		jsonResponse({
			device_code: 'dc-late',
			user_code: 'LATE-0001',
			verification_uri: 'https://auth.example.com/verify',
			expires_in: 60,
			interval: 1,
		}),
	)
	const started = await startDeviceAuthorization({
		env,
		...baseStart,
		provider: 'late-provider',
		fetchImpl,
	})
	expect(started.ok).toBe(true)
	if (!started.ok) return
	const pending = await loadDevicePendingSession({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
	})
	expect(pending).not.toBeNull()
	if (!pending) return
	// Simulate persist finishing after the device code expired.
	pending.expiresAtMs = Date.now() - 5_000
	await storeDevicePendingSession({
		env,
		sessionId: started.sessionId,
		session: pending,
	})
	expect(
		await loadDevicePendingSession({
			env,
			userId: baseStart.userId,
			sessionId: started.sessionId,
		}),
	).toBeNull()

	// Re-seed an approved-but-expired session the way poll would leave it.
	pending.approvedTokenPayload = { access_token: 'at-late' }
	pending.expiresAtMs = Date.now() - 1_000
	await env.OAUTH_KV!.put(
		`integration-device-session-v2:${baseStart.userId}:${started.sessionId}`,
		await sealPlatformSecret(
			env,
			'integration-device-session',
			`integration-device-session-v2:${baseStart.userId}:${started.sessionId}`,
			JSON.stringify(pending),
		),
	)
	await completeDevicePendingSession({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
		completion: {
			refreshTokenSaved: false,
			allowedHosts: ['api.example.com'],
			hostApprovalLinks: [],
			integrationName: 'late-provider',
			nextSteps: null,
		},
	})
	const receipt = await loadDevicePendingSession({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
	})
	expect(receipt?.completion?.integrationName).toBe('late-provider')
	expect(receipt?.expiresAtMs).toBeGreaterThan(Date.now() + 4 * 60 * 1000)
})

test('pollDeviceAuthorization returns access_denied and expired_token', async () => {
	const env = createSqliteEnv()
	const fetchDenied = vi
		.fn()
		.mockResolvedValueOnce(
			jsonResponse({
				device_code: 'dc-deny',
				user_code: 'DENY-0001',
				verification_uri: 'https://auth.example.com/verify',
				expires_in: 600,
				interval: 1,
			}),
		)
		.mockResolvedValueOnce(jsonResponse({ error: 'access_denied' }, 400))
	const deniedStart = await startDeviceAuthorization({
		env,
		...baseStart,
		provider: 'deny-provider',
		fetchImpl: fetchDenied,
	})
	expect(deniedStart.ok).toBe(true)
	if (!deniedStart.ok) return
	const denied = await pollDeviceAuthorization({
		env,
		userId: baseStart.userId,
		sessionId: deniedStart.sessionId,
		fetchImpl: fetchDenied,
		nowMs: Date.now() + 5_000,
	})
	expect(denied.ok).toBe(false)
	if (denied.ok) return
	expect(denied.status).toBe('access_denied')

	const fetchExpired = vi
		.fn()
		.mockResolvedValueOnce(
			jsonResponse({
				device_code: 'dc-exp',
				user_code: 'EXPI-0001',
				verification_uri: 'https://auth.example.com/verify',
				expires_in: 600,
				interval: 1,
			}),
		)
		.mockResolvedValueOnce(jsonResponse({ error: 'expired_token' }, 400))
	const expiredStart = await startDeviceAuthorization({
		env,
		...baseStart,
		provider: 'expire-provider',
		fetchImpl: fetchExpired,
	})
	expect(expiredStart.ok).toBe(true)
	if (!expiredStart.ok) return
	const expired = await pollDeviceAuthorization({
		env,
		userId: baseStart.userId,
		sessionId: expiredStart.sessionId,
		fetchImpl: fetchExpired,
		nowMs: Date.now() + 5_000,
	})
	expect(expired.ok).toBe(false)
	if (expired.ok) return
	expect(expired.status).toBe('expired_token')
})

test('pollDeviceAuthorization enforces interval without hitting the provider', async () => {
	const env = createSqliteEnv()
	const fetchImpl = vi
		.fn()
		.mockResolvedValueOnce(
			jsonResponse({
				device_code: 'dc-interval',
				user_code: 'INTV-0001',
				verification_uri: 'https://auth.example.com/verify',
				expires_in: 600,
				interval: 10,
			}),
		)
		.mockResolvedValueOnce(
			jsonResponse({ error: 'authorization_pending' }, 400),
		)
	const started = await startDeviceAuthorization({
		env,
		...baseStart,
		provider: 'interval-provider',
		fetchImpl,
	})
	expect(started.ok).toBe(true)
	if (!started.ok) return
	const t0 = Date.now() + 20_000
	const first = await pollDeviceAuthorization({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
		fetchImpl,
		nowMs: t0,
	})
	expect(first.ok && first.status === 'authorization_pending').toBe(true)
	expect(fetchImpl).toHaveBeenCalledTimes(2)
	const second = await pollDeviceAuthorization({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
		fetchImpl,
		nowMs: t0 + 1_000,
	})
	expect(second.ok && second.status === 'authorization_pending').toBe(true)
	expect(fetchImpl).toHaveBeenCalledTimes(2)
})

test('pollDeviceAuthorization increases interval after connection timeout', async () => {
	const env = createSqliteEnv()
	const fetchImpl = vi
		.fn()
		.mockResolvedValueOnce(
			jsonResponse({
				device_code: 'dc-timeout',
				user_code: 'TIME-0001',
				verification_uri: 'https://auth.example.com/verify',
				expires_in: 600,
				interval: 5,
			}),
		)
		.mockRejectedValueOnce(new Error('The operation was aborted'))
	const started = await startDeviceAuthorization({
		env,
		...baseStart,
		provider: 'timeout-provider',
		fetchImpl,
	})
	expect(started.ok).toBe(true)
	if (!started.ok) return
	const t0 = Date.now() + 10_000
	const timedOut = await pollDeviceAuthorization({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
		fetchImpl,
		nowMs: t0,
	})
	expect(timedOut.ok).toBe(false)
	if (timedOut.ok) return
	expect(timedOut.status).toBe('provider_error')
	const stored = await loadDevicePendingSession({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
	})
	expect(stored?.intervalSeconds).toBe(10)
	expect(stored?.nextPollAtMs).toBe(t0 + 10_000)
	// Interval gate must block another provider hit until nextPollAtMs.
	const gated = await pollDeviceAuthorization({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
		fetchImpl,
		nowMs: t0 + 1_000,
	})
	expect(gated.ok && gated.status === 'authorization_pending').toBe(true)
	expect(fetchImpl).toHaveBeenCalledTimes(2)
})

test('startDeviceAuthorization fills Google defaults when scopes are empty', async () => {
	const env = createSqliteEnv()
	const fetchImpl = vi.fn(
		async (_input: RequestInfo | URL, init?: RequestInit) => {
			const body = String(init?.body ?? '')
			expect(body).toContain('scope=openid+email+profile')
			return jsonResponse({
				device_code: 'secret-device-code',
				user_code: 'ABCD-EFGH',
				verification_uri: 'https://accounts.google.com/device',
				expires_in: 600,
				interval: 5,
			})
		},
	)
	const started = await startDeviceAuthorization({
		env,
		...baseStart,
		deviceAuthorizationUrl: 'https://oauth2.googleapis.com/device/code',
		tokenUrl: 'https://oauth2.googleapis.com/token',
		authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
		scopes: [],
		allowedHosts: [
			'oauth2.googleapis.com',
			'accounts.google.com',
			'api.example.com',
		],
		provider: 'google-personal',
		fetchImpl,
	})
	expect(started.ok).toBe(true)
	if (!started.ok) return
	expect(fetchImpl).toHaveBeenCalledOnce()
	const stored = await loadDevicePendingSession({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
	})
	expect(stored?.scopes).toEqual(['openid', 'email', 'profile'])
})

test('startDeviceAuthorization fills Google defaults from the device host alone', async () => {
	const env = createSqliteEnv()
	const fetchImpl = vi.fn(
		async (_input: RequestInfo | URL, init?: RequestInit) => {
			const body = String(init?.body ?? '')
			expect(body).toContain('scope=openid+email+profile')
			return jsonResponse({
				device_code: 'secret-device-code',
				user_code: 'WXYZ-1234',
				verification_uri: 'https://accounts.google.com/device',
				expires_in: 600,
				interval: 5,
			})
		},
	)
	const started = await startDeviceAuthorization({
		env,
		...baseStart,
		deviceAuthorizationUrl: 'https://oauth2.googleapis.com/device/code',
		tokenUrl: 'https://oauth2.googleapis.com/token',
		authorizeUrl: null,
		scopes: [],
		allowedHosts: ['oauth2.googleapis.com', 'api.example.com'],
		provider: 'google-personal',
		fetchImpl,
	})
	expect(started.ok).toBe(true)
	if (!started.ok) return
	const stored = await loadDevicePendingSession({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
	})
	expect(stored?.scopes).toEqual(['openid', 'email', 'profile'])
})

test('startDeviceAuthorization refuses empty scopes for Slack without defaults', async () => {
	const env = createSqliteEnv()
	const fetchImpl = vi.fn()
	const started = await startDeviceAuthorization({
		env,
		...baseStart,
		deviceAuthorizationUrl: 'https://slack.com/api/oauth.v2.device',
		tokenUrl: 'https://slack.com/api/oauth.v2.access',
		authorizeUrl: null,
		scopes: [],
		allowedHosts: ['slack.com', 'api.example.com'],
		provider: 'slack',
		fetchImpl,
	})
	expect(started.ok).toBe(false)
	if (started.ok) return
	expect(started.status).toBe(400)
	expect(started.error).toContain('requires OAuth scopes')
	expect(fetchImpl).not.toHaveBeenCalled()
})

test('pending sessions are sealed at rest and bound to user and session', async () => {
	const env = createSqliteEnv()
	const fetchImpl = vi.fn(async () =>
		jsonResponse({
			device_code: 'dc-sealed-secret',
			user_code: 'SEAL-0001',
			verification_uri: 'https://auth.example.com/verify',
			expires_in: 600,
			interval: 5,
		}),
	)
	const started = await startDeviceAuthorization({
		env,
		...baseStart,
		provider: 'sealed-provider',
		clientSecret: 'client-secret-sealed',
		fetchImpl,
	})
	expect(started.ok).toBe(true)
	if (!started.ok) return
	const key = `integration-device-session-v2:${baseStart.userId}:${started.sessionId}`
	const stored = await env.OAUTH_KV!.get(key)
	expect(stored).toMatch(/^v2\./)
	expect(stored).not.toContain('dc-sealed-secret')
	expect(stored).not.toContain('client-secret-sealed')
	const loaded = await loadDevicePendingSession({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
	})
	expect(loaded?.deviceCode).toBe('dc-sealed-secret')

	// A ciphertext copied to another user's or session's key does not open.
	await env.OAUTH_KV!.put(
		`integration-device-session-v2:other-user:${started.sessionId}`,
		stored!,
	)
	expect(
		await loadDevicePendingSession({
			env,
			userId: 'other-user',
			sessionId: started.sessionId,
		}),
	).toBeNull()
	await env.OAUTH_KV!.put(
		`integration-device-session-v2:${baseStart.userId}:other-session`,
		stored!,
	)
	expect(
		await loadDevicePendingSession({
			env,
			userId: baseStart.userId,
			sessionId: 'other-session',
		}),
	).toBeNull()
})

test('old session keys expose only completed receipts across an upgrade', async () => {
	const env = createSqliteEnv()
	const started = await startDeviceAuthorization({
		env,
		...baseStart,
		fetchImpl: async () =>
			jsonResponse({
				device_code: 'dc-upgrade',
				user_code: 'UPGR-0001',
				verification_uri: 'https://auth.example.com/verify',
				expires_in: 600,
				interval: 5,
			}),
	})
	if (!started.ok) throw new Error('start failed')
	const identity = {
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
	}
	const pending = await loadDevicePendingSession(identity)
	if (!pending) throw new Error('pending session missing')
	const key = `integration-device-session:${identity.userId}:${identity.sessionId}`
	expect(await env.OAUTH_KV!.get(key)).toBeNull()
	await consumeDevicePendingSession(identity)
	const writeOldSession = async (session: typeof pending) => {
		await env.OAUTH_KV!.put(
			key,
			await sealPlatformSecret(
				env,
				'integration-device-session',
				key,
				JSON.stringify(session),
			),
		)
	}
	await writeOldSession({
		...pending,
		approvedTokenPayload: { access_token: 'old-approval' },
	})
	expect(await loadDevicePendingSession(identity)).toBeNull()
	const completion = {
		refreshTokenSaved: false,
		allowedHosts: ['api.example.com'],
		hostApprovalLinks: [],
		integrationName: pending.provider,
		nextSteps: null,
	}
	await writeOldSession({ ...pending, deviceCode: '', completion })
	expect((await loadDevicePendingSession(identity))?.completion).toEqual(
		completion,
	)
})

test('plaintext pending sessions fail closed', async () => {
	const env = createSqliteEnv()
	const fetchImpl = vi.fn(async () =>
		jsonResponse({
			device_code: 'dc-legacy',
			user_code: 'LEGA-0001',
			verification_uri: 'https://auth.example.com/verify',
			expires_in: 600,
			interval: 5,
		}),
	)
	const started = await startDeviceAuthorization({
		env,
		...baseStart,
		provider: 'legacy-provider',
		fetchImpl,
	})
	expect(started.ok).toBe(true)
	if (!started.ok) return
	const pending = await loadDevicePendingSession({
		env,
		userId: baseStart.userId,
		sessionId: started.sessionId,
	})
	expect(pending?.deviceCode).toBe('dc-legacy')
	const key = `integration-device-session-v2:${baseStart.userId}:${started.sessionId}`
	await env.OAUTH_KV!.put(key, JSON.stringify(pending))
	expect(
		await loadDevicePendingSession({
			env,
			userId: baseStart.userId,
			sessionId: started.sessionId,
		}),
	).toBeNull()
})
