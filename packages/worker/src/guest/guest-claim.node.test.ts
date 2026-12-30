import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createAuthCookie, setAuthSessionSecret } from '#app/auth-session.ts'
import { endBrowserAccountActivation } from '#app/auth-session-revocation.ts'
import { handleGuestClaimPost } from '../../start/server/guest-claim-protocol.ts'
import type * as DeploymentEnv from '#app/deployment-env.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	createGuestAccount,
	guestClaimReservationStaleWindowMs,
	readClaimedGuestOrgForSlug,
	readGuestAccountByPerson,
	reserveGuestClaim,
} from './guest-accounts.ts'
import {
	convertGuestInPlace,
	guestClaimDonePath,
	mergeGuestIntoAccount,
} from './guest-claim.ts'
import { recordSystemEmailSends } from '#worker/email/system-email-sends.ts'
import { logAuditEventSpy } from '#worker/test-support/audit-log-spy.ts'
import {
	consoleError,
	consoleWarn,
} from '#worker/test-support/console-spies.ts'
import {
	describeClaimCodeDelivery,
	finishGuestClaim,
	guestClaimCodeMaxAttempts,
	guestClaimStartRateLimit,
	startGuestClaim,
} from './guest-claim-code.ts'

const sendGatedTransactionalEmail = vi.hoisted(() =>
	vi.fn(
		async (): Promise<
			{ ok: true; messageId?: string | null } | { ok: false; error: string }
		> => ({ ok: true }),
	),
)
const runtime = vi.hoisted(() => ({ nonProduction: true }))
const getStartRequestEnv = vi.hoisted(() => vi.fn<() => Env>())
vi.mock('../../start/server/request-env.ts', () => ({ getStartRequestEnv }))
const maybeGrantSignupWelcomeCredits = vi.hoisted(() => vi.fn(async () => {}))
const scheduleFounderWelcomeEmail = vi.hoisted(() => vi.fn())
const runOrgResourceTransfer = vi.hoisted(() => vi.fn())
vi.mock('#worker/org-transfer/apply.ts', () => ({ runOrgResourceTransfer }))
vi.mock('#worker/email/transactional-send-policy.ts', () => ({
	sendGatedTransactionalEmail,
}))
vi.mock('#worker/billing/signup-welcome-credits.ts', () => ({
	maybeGrantSignupWelcomeCredits,
}))
vi.mock('#app/founder-welcome-email.ts', () => ({
	scheduleFounderWelcomeEmail,
}))
vi.mock('#app/deployment-env.ts', async (importOriginal) => ({
	...(await importOriginal<typeof DeploymentEnv>()),
	isNonProductionRuntime: () => runtime.nonProduction,
}))

const requestUrl = 'https://kody.test/mcp'
const start = new Date('2026-11-04T07:00:00.000Z')

async function setup(now = start) {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const auditSqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		auditSqlite,
		new URL('../../audit-migrations/', import.meta.url),
	)
	const env = {
		APP_DB: db,
		AUDIT_DB: createD1FromSqlite(auditSqlite),
		APP_BASE_URL: 'https://kody.test',
		COOKIE_SECRET: 'guest-claim-test-secret-for-session-cookies',
		SECRET_STORE_KEY: 'guest-test-secret-store-key-32-characters-ok',
	} as unknown as Env
	const created = await createGuestAccount({
		env,
		requestIp: '203.0.113.7',
		clientName: 'Test Agent',
		now,
	})
	if (!created.ok) throw new Error('guest was not created')
	const guest = await readGuestAccountByPerson(db, created.personId)
	if (!guest) throw new Error('guest row missing')
	return { sqlite, db, env, guest, created }
}

test('agent-led claim emails a code, then converts the guest in place keeping the same person', async () => {
	const today = new Date()
	const start = new Date(
		Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1) - 1,
	)
	const { sqlite, env, guest, created } = await setup(start)
	const started = await startGuestClaim({
		env,
		guest,
		email: 'Claimer@Example.test',
		username: 'claimer',
		requestUrl,
		now: start,
	})
	expect(started).toMatchObject({ email: 'claimer@example.test', mode: 'new' })
	expect(sendGatedTransactionalEmail).toHaveBeenCalledWith(
		expect.objectContaining({
			kind: 'guest_claim_code',
			message: expect.objectContaining({ to: 'claimer@example.test' }),
		}),
	)
	// The claim starts before rollover but D1 processes the deletion afterward.
	sqlite
		.prepare(
			`INSERT INTO org_limit_overrides
		 (org_id, limit_key, limit_value, reason, set_by_user_id, created_at, updated_at)
		 VALUES (?, 'executes_safety_cap_per_month', 100000, 'guest_account', ?,
		         date('now', 'start of month', '-1 day'), date('now', 'start of month', '-1 day'))`,
		)
		.run(created.personalOrgId, created.personId)
	const result = await finishGuestClaim({
		env,
		guest,
		code: started.devCode!,
		baseUrl: 'https://kody.test',
		now: start,
	})
	expect(result).toMatchObject({
		mode: 'new',
		username: 'claimer',
		personId: created.personId,
		personalOrgId: created.personalOrgId,
	})
	const user = sqlite
		.prepare(
			'SELECT username, email, guest_expires_at FROM users WHERE stable_user_id = ?',
		)
		.get(created.personId)
	expect(user).toEqual({
		username: 'claimer',
		email: 'claimer@example.test',
		guest_expires_at: null,
	})
	expect(maybeGrantSignupWelcomeCredits).not.toHaveBeenCalled()
	expect(
		sqlite
			.prepare('SELECT signup_welcome_credits_pending FROM orgs WHERE id = ?')
			.get(created.personalOrgId),
	).toEqual({ signup_welcome_credits_pending: 0 })
	const overrides = sqlite
		.prepare('SELECT COUNT(*) AS n FROM org_limit_overrides WHERE org_id = ?')
		.get(created.personalOrgId) as { n: number }
	expect(overrides.n).toBe(0)
	expect(
		sqlite
			.prepare(
				`SELECT limit_value, ceiling FROM monthly_safety_cap_snapshots
		 WHERE org_id = ? AND limit_key = 'executes_safety_cap_per_month'
		   AND month = strftime('%Y-%m', 'now', 'start of month', '-1 day')`,
			)
			.get(created.personalOrgId),
	).toEqual({ limit_value: 100000, ceiling: 1 })
	const claimed = await readGuestAccountByPerson(env.APP_DB, created.personId)
	expect(claimed?.claimedAt).toBeTruthy()
	const { guest_slug: guestSlug } = sqlite
		.prepare('SELECT guest_slug FROM guest_accounts WHERE person_id = ?')
		.get(created.personId) as { guest_slug: string }
	expect(guestSlug).toMatch(/^guest-/)
	expect(
		await readClaimedGuestOrgForSlug(env.APP_DB, {
			slug: guestSlug,
			personId: created.personId,
		}),
	).toBe(created.personalOrgId)
	expect(
		await readClaimedGuestOrgForSlug(env.APP_DB, {
			slug: guestSlug,
			personId: 'someone-else',
		}),
	).toBeNull()
})

test('racing in-place claims only convert the guest and schedule one welcome email', async () => {
	const { sqlite, db, env, guest, created } = await setup()
	const originalBatch = db.batch.bind(db)
	let batchCalls = 0
	let firstBatchEntered!: () => void
	let releaseBatches!: () => void
	const firstBatch = new Promise<void>((resolve) => {
		firstBatchEntered = resolve
	})
	const batchGate = new Promise<void>((resolve) => {
		releaseBatches = resolve
	})
	db.batch = async (statements) => {
		batchCalls++
		if (batchCalls === 1) firstBatchEntered()
		await batchGate
		return await originalBatch(statements)
	}
	scheduleFounderWelcomeEmail.mockClear()
	maybeGrantSignupWelcomeCredits.mockClear()

	const firstClaim = convertGuestInPlace({
		env,
		guest,
		email: 'first@example.test',
		username: 'first-claimer',
		now: start,
	})
	await firstBatch
	await expect(
		convertGuestInPlace({
			env,
			guest,
			email: 'second@example.test',
			username: 'second-claimer',
			now: start,
		}),
	).rejects.toMatchObject({
		code: 'already_claimed',
		message: 'This guest account was already claimed.',
	})
	// Only the winner reached conversion. Recording its newsletter choice
	// uses a separate batch after the guest reservation has settled.
	expect(batchCalls).toBe(1)
	releaseBatches()

	await expect(firstClaim).resolves.toMatchObject({ username: 'first-claimer' })
	expect(
		sqlite
			.prepare(
				'SELECT recipient_id FROM marketing_consent_outbox WHERE recipient_id = ?',
			)
			.all(created.personId),
	).toEqual([{ recipient_id: created.personId }])
	expect(
		sqlite
			.prepare('SELECT username FROM users WHERE stable_user_id = ?')
			.get(created.personId),
	).toEqual({ username: 'first-claimer' })
	expect(
		sqlite
			.prepare('SELECT slug FROM orgs WHERE id = ?')
			.get(created.personalOrgId),
	).toEqual({ slug: 'first-claimer' })
	expect(
		sqlite
			.prepare('SELECT handle FROM handles WHERE org_id = ?')
			.all(created.personalOrgId),
	).toEqual([{ handle: 'first-claimer' }])
	expect(scheduleFounderWelcomeEmail).toHaveBeenCalledTimes(1)
	expect(maybeGrantSignupWelcomeCredits).not.toHaveBeenCalled()
})

test('a successful guest conversion never shows another account as the new owner', async () => {
	const { db, env, guest, created } = await setup(new Date())
	getStartRequestEnv.mockReturnValueOnce(env)
	const started = await startGuestClaim({
		env,
		guest,
		email: 'claimed@example.test',
		username: 'claimed-account',
		requestUrl,
	})
	setAuthSessionSecret(env.COOKIE_SECRET)
	const active = await createAuthCookie(
		{
			stableUserId: created.personId,
			email: created.email,
			rememberMe: true,
		},
		true,
	)
	const code = created.claimCode
	const request = new Request('https://kody.test/claim/' + code, {
		method: 'POST',
		headers: { Origin: 'https://kody.test', Cookie: active.split(';')[0]! },
		body: new URLSearchParams({
			action: 'email_finish',
			code: started.devCode!,
		}),
	})
	await endBrowserAccountActivation(request, env)
	const response = await handleGuestClaimPost({ request, params: { code } })
	expect(response.status).toBe(303)
	expect(response.headers.get('Location')).toBe(
		'/login?intent=add-account&formError=account_claimed_sign_in',
	)
	expect(response.headers.getSetCookie()).toEqual([])
	expect(
		(await readGuestAccountByPerson(db, created.personId))?.claimedAt,
	).toBeTruthy()
})

test('a concurrent merge loses its reservation without transferring resources', async () => {
	const { sqlite, db, env, guest, created } = await setup()
	runOrgResourceTransfer.mockClear()
	expect(
		await reserveGuestClaim(db, {
			personId: guest.personId,
			attemptId: 'first-merge',
			now: start.toISOString(),
			staleBefore: new Date(
				start.getTime() - guestClaimReservationStaleWindowMs,
			).toISOString(),
		}),
	).toBe(true)
	await expect(
		mergeGuestIntoAccount({
			env,
			guest,
			target: {
				dbUserId: 2,
				personId: 'target-person',
				personalOrgId: 'target-org',
				username: 'target',
				email: 'target@example.test',
			},
			baseUrl: 'https://kody.test',
			now: start,
		}),
	).rejects.toMatchObject({ code: 'already_claimed' })
	expect(runOrgResourceTransfer).not.toHaveBeenCalled()
	expect(
		sqlite
			.prepare('SELECT username FROM users WHERE stable_user_id = ?')
			.get(created.personId),
	).toEqual({ username: created.username })
	expect(
		(await readGuestAccountByPerson(db, guest.personId))?.claimedAt,
	).toBeNull()
})

test('a merge stops before the next step after its reservation is taken over', async () => {
	const { sqlite, db, env, guest, created } = await setup()
	const originalBatch = db.batch.bind(db)
	let batchCalls = 0
	db.batch = async (statements) => {
		batchCalls++
		return await originalBatch(statements)
	}
	runOrgResourceTransfer.mockReset().mockImplementationOnce(async () => {
		await db
			.prepare(
				`UPDATE guest_accounts SET claim_attempt_id = ?, claim_attempt_at = ?
				 WHERE person_id = ? AND claimed_at IS NULL`,
			)
			.bind('replacement-attempt', new Date().toISOString(), guest.personId)
			.run()
		return { outcome: 'completed', leftovers: {} }
	})

	await expect(
		mergeGuestIntoAccount({
			env,
			guest,
			target: {
				dbUserId: 2,
				personId: 'target-person',
				personalOrgId: 'target-org',
				username: 'target',
				email: 'target@example.test',
			},
			baseUrl: 'https://kody.test',
			now: start,
		}),
	).rejects.toMatchObject({
		code: 'already_claimed',
		message: 'This guest account was already claimed.',
	})
	expect(runOrgResourceTransfer).toHaveBeenCalledTimes(1)
	expect(batchCalls).toBe(0)
	expect(
		sqlite
			.prepare('SELECT username FROM users WHERE stable_user_id = ?')
			.get(created.personId),
	).toEqual({ username: created.username })
	expect(
		sqlite
			.prepare(
				'SELECT claim_attempt_id FROM guest_accounts WHERE person_id = ?',
			)
			.get(guest.personId),
	).toEqual({ claim_attempt_id: 'replacement-attempt' })
})

test('a merge reservation prevents a concurrent in-place conversion', async () => {
	const { sqlite, db, env, guest, created } = await setup()
	expect(
		await reserveGuestClaim(db, {
			personId: guest.personId,
			attemptId: 'first-merge',
			now: start.toISOString(),
			staleBefore: new Date(
				start.getTime() - guestClaimReservationStaleWindowMs,
			).toISOString(),
		}),
	).toBe(true)
	await expect(
		convertGuestInPlace({
			env,
			guest,
			email: 'second@example.test',
			username: 'second-claimer',
			now: start,
		}),
	).rejects.toMatchObject({ code: 'already_claimed' })
	expect(
		sqlite
			.prepare('SELECT username FROM users WHERE stable_user_id = ?')
			.get(created.personId),
	).toEqual({ username: created.username })
})

test('a failed merge transfer releases its reservation so the guest can retry', async () => {
	const { sqlite, env, guest } = await setup()
	consoleError.mockImplementation(() => {})
	runOrgResourceTransfer.mockReset().mockResolvedValue({
		outcome: 'failed',
		failure: { failed_step: 'test' },
		refusals: [],
	})
	await expect(
		mergeGuestIntoAccount({
			env,
			guest,
			target: {
				dbUserId: 2,
				personId: 'target-person',
				personalOrgId: 'target-org',
				username: 'target',
				email: 'target@example.test',
			},
			baseUrl: 'https://kody.test',
			now: start,
		}),
	).rejects.toMatchObject({ code: 'merge_blocked' })
	expect(
		sqlite
			.prepare(
				'SELECT claim_attempt_id FROM guest_accounts WHERE person_id = ?',
			)
			.get(guest.personId),
	).toEqual({ claim_attempt_id: null })
	await expect(
		convertGuestInPlace({
			env,
			guest,
			email: 'retry@example.test',
			username: 'retry-claimer',
			now: start,
		}),
	).resolves.toMatchObject({ username: 'retry-claimer' })
	consoleError.mockRestore()
})

test('claim codes stop working after too many wrong tries or once expired', async () => {
	const { env, guest } = await setup()
	await startGuestClaim({
		env,
		guest,
		email: 'person@example.test',
		username: 'person',
		requestUrl,
		now: start,
	})
	for (let attempt = 0; attempt < guestClaimCodeMaxAttempts; attempt++) {
		await expect(
			finishGuestClaim({
				env,
				guest,
				code: '000000x',
				baseUrl: 'https://kody.test',
				now: start,
			}),
		).rejects.toMatchObject({ code: 'code_invalid' })
	}
	await expect(
		finishGuestClaim({
			env,
			guest,
			code: '000000',
			baseUrl: 'https://kody.test',
			now: start,
		}),
	).rejects.toMatchObject({ code: 'code_missing' })

	const restarted = await startGuestClaim({
		env,
		guest,
		email: 'person@example.test',
		username: 'person',
		requestUrl,
		now: start,
	})
	await expect(
		finishGuestClaim({
			env,
			guest,
			code: restarted.devCode!,
			baseUrl: 'https://kody.test',
			now: new Date(start.getTime() + 16 * 60 * 1000),
		}),
	).rejects.toMatchObject({ code: 'code_expired' })
})

test('parallel wrong codes consume at most five attempts', async () => {
	const { env, guest, sqlite } = await setup()
	const started = await startGuestClaim({
		env,
		guest,
		email: 'person@example.test',
		username: 'person',
		requestUrl,
		now: start,
	})
	const wrong = started.devCode === '111111' ? '222222' : '111111'
	const results = await Promise.all(
		Array.from({ length: 50 }, () =>
			finishGuestClaim({
				env,
				guest,
				code: wrong,
				baseUrl: requestUrl,
				now: start,
			}).catch((error: unknown) => error),
		),
	)
	expect(
		results.filter(
			(result) => (result as { code: string }).code === 'code_invalid',
		),
	).toHaveLength(5)
	expect(sqlite.prepare('SELECT * FROM guest_claim_codes').all()).toHaveLength(
		0,
	)
	await expect(
		finishGuestClaim({
			env,
			guest,
			code: started.devCode!,
			baseUrl: requestUrl,
			now: start,
		}),
	).rejects.toMatchObject({ code: 'code_missing' })
})

test('parallel correct codes finish once', async () => {
	const { env, guest } = await setup()
	const started = await startGuestClaim({
		env,
		guest,
		email: 'person@example.test',
		username: 'person',
		requestUrl,
		now: start,
	})
	const results = await Promise.allSettled(
		Array.from({ length: 2 }, () =>
			finishGuestClaim({
				env,
				guest,
				code: started.devCode!,
				baseUrl: requestUrl,
				now: start,
			}),
		),
	)
	expect(
		results.filter((result) => result.status === 'fulfilled'),
	).toHaveLength(1)
})

test('a failed production send leaves no code row', async () => {
	const { env, guest, sqlite } = await setup()
	runtime.nonProduction = false
	sendGatedTransactionalEmail.mockResolvedValueOnce({
		ok: false,
		error: 'provider_error',
	})
	try {
		await expect(
			startGuestClaim({
				env,
				guest,
				email: 'person@example.test',
				username: 'person',
				requestUrl,
				now: start,
			}),
		).rejects.toMatchObject({ code: 'send_failed' })
		expect(
			sqlite.prepare('SELECT * FROM guest_claim_codes').all(),
		).toHaveLength(0)
	} finally {
		runtime.nonProduction = true
	}
})

test.each([
	['guest-claim-start:email:person@example.test', 5, 'start'],
	['guest-claim-start:ip:203.0.113.8', 10, 'start'],
	['guest-claim-finish:email:person@example.test', 10, 'finish'],
	['guest-claim-finish:ip:203.0.113.8', 30, 'finish'],
] as const)('claim limits apply to %s', async (key, cap, phase) => {
	const { env, guest, sqlite } = await setup()
	const started = await startGuestClaim({
		env,
		guest,
		email: 'person@example.test',
		username: 'person',
		requestUrl,
		now: start,
	})
	for (let i = 0; i < cap; i++)
		sqlite
			.prepare('INSERT INTO _rate_limits (key, ts) VALUES (?, ?)')
			.run(key, Math.floor(Date.now() / 1000))
	const result =
		phase === 'start'
			? startGuestClaim({
					env,
					guest,
					email: 'PERSON@example.test',
					username: 'person',
					requestUrl,
					requestIp: '203.0.113.8',
					now: start,
				})
			: finishGuestClaim({
					env,
					guest,
					code: started.devCode!,
					baseUrl: requestUrl,
					requestIp: '203.0.113.8',
					now: start,
				})
	await expect(result).rejects.toMatchObject({ code: 'rate_limited' })
	expect(
		sqlite.prepare('SELECT attempts FROM guest_claim_codes').get(),
	).toEqual({ attempts: 0 })
})

test('a merge request needs an existing account for that email', async () => {
	const { env, guest } = await setup()
	await expect(
		startGuestClaim({
			env,
			guest,
			email: 'nobody@example.test',
			merge: true,
			requestUrl,
			now: start,
		}),
	).rejects.toMatchObject({ code: 'no_account' })
})

test('the claimed confirmation link carries no claim details', () => {
	expect(guestClaimDonePath('abc')).toBe('/claim/abc?result=claimed')
})

test('a guest can only ask for a few fresh claim codes per hour', async () => {
	const { env, guest } = await setup()
	for (
		let started = 0;
		started < guestClaimStartRateLimit.maxRequests;
		started++
	) {
		await startGuestClaim({
			env,
			guest,
			email: 'person@example.test',
			username: 'person',
			requestUrl,
			now: start,
		})
	}
	await expect(
		startGuestClaim({
			env,
			guest,
			email: 'person@example.test',
			username: 'person',
			requestUrl,
			now: start,
		}),
	).rejects.toMatchObject({ code: 'rate_limited' })
})

test('production claim starts return the provider message id and log the send outcome', async () => {
	const { env, guest } = await setup()
	runtime.nonProduction = false
	try {
		sendGatedTransactionalEmail.mockResolvedValueOnce({
			ok: true,
			messageId: '<claim-1@kody.test>',
		})
		const started = await startGuestClaim({
			env,
			guest,
			email: 'person@example.test',
			username: 'person',
			requestUrl,
			now: start,
		})
		expect(started).toMatchObject({
			devCode: null,
			providerMessageId: '<claim-1@kody.test>',
			codeDelivery: 'accepted',
		})
		expect(logAuditEventSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'guest_claim_code_sent',
				result: 'success',
				reason: 'mode=new;message_id=<claim-1@kody.test>',
			}),
		)

		consoleWarn.mockImplementation(() => {})
		sendGatedTransactionalEmail.mockRejectedValueOnce(new Error('boom'))
		await expect(
			startGuestClaim({
				env,
				guest,
				email: 'person@example.test',
				username: 'person',
				requestUrl,
				now: start,
			}),
		).rejects.toMatchObject({ code: 'send_failed' })
		expect(logAuditEventSpy).toHaveBeenLastCalledWith(
			expect.objectContaining({
				action: 'guest_claim_code_sent',
				result: 'failure',
				reason: 'mode=new;error=provider_error',
			}),
		)
		expect(consoleWarn).toHaveBeenCalledWith('guest-claim-code-send-threw', {
			error: 'boom',
		})
	} finally {
		runtime.nonProduction = true
	}
})

test('wrong claim codes report what the mail provider said about the code email', async () => {
	const { env, guest } = await setup()
	await startGuestClaim({
		env,
		guest,
		email: 'person@example.test',
		username: 'person',
		requestUrl,
		now: start,
	})
	await expect(
		finishGuestClaim({
			env,
			guest,
			code: '000000x',
			baseUrl: 'https://kody.test',
			now: start,
		}),
	).rejects.toMatchObject({
		code: 'code_invalid',
		deliveryNote: describeClaimCodeDelivery(null),
	})
	await recordSystemEmailSends({
		db: env.APP_DB,
		providerMessageId: '<claim-2@kody.test>',
		recipients: ['person@example.test'],
		sender: 'kody@kody.test',
		kind: 'guest_claim_code',
		now: start,
	})
	await expect(
		finishGuestClaim({
			env,
			guest,
			code: '000001x',
			baseUrl: 'https://kody.test',
			now: start,
		}),
	).rejects.toMatchObject({
		deliveryNote: expect.stringContaining(
			'accepted the code email (message <claim-2@kody.test>) but has not confirmed delivery yet',
		),
	})
})

test('claim code delivery notes follow the latest delivery report', () => {
	const send = {
		providerMessageId: '<m@kody.test>',
		recipient: 'person@example.test',
		sender: 'kody@kody.test',
		kind: 'guest_claim_code',
		sentAt: start.toISOString(),
		deliveryStatusAt: start.toISOString(),
		hardBouncedAt: null,
	}
	expect(
		describeClaimCodeDelivery({ ...send, deliveryStatus: 'delivered' }),
	).toContain('was delivered to the recipient')
	expect(
		describeClaimCodeDelivery({ ...send, deliveryStatus: 'deferred' }),
	).toContain('is delayed')
	expect(
		describeClaimCodeDelivery({ ...send, deliveryStatus: 'bounced' }),
	).toContain('was not delivered (bounced)')
})
