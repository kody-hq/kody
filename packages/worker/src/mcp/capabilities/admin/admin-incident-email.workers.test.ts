import { applyD1Migrations, env } from 'cloudflare:test'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { http, HttpResponse } from 'msw'
import { beforeAll, expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	systemEmailDayKey,
	systemEmailLimits,
} from '#worker/email/system-email.ts'
import { createMswWorkerServer } from '#worker/test-support/msw-worker-server.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { seedAccount } from '#worker/test-support/workers-seed.ts'
import { adminIncidentAudienceResolveCapability as resolve } from './admin-incident-audience-resolve.ts'
import { adminIncidentEmailSendCapability as send } from './admin-incident-email-send.ts'

vi.unmock('#worker/audit-log.ts')
const mocks = vi.hoisted(() => ({ packageEvent: vi.fn(async () => []) }))
vi.mock('#worker/email/system-email-sent-package-subscriptions.ts', () => ({
	dispatchSystemEmailSentSubscriptionEvent: mocks.packageEvent,
}))

const bindings = env as typeof env & {
	TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1]
	TEST_AUDIT_MIGRATIONS: Parameters<typeof applyD1Migrations>[1]
}
const sandbox = {
	...env,
	APP_BASE_URL: 'https://example.com',
	SENTRY_ENVIRONMENT: 'preview',
	SYSTEM_EMAIL_DOMAIN: 'example.com',
	CLOUDFLARE_ACCOUNT_ID: 'test-account',
	CLOUDFLARE_API_BASE_URL: 'https://cloudflare.example.com',
	CLOUDFLARE_API_TOKEN: 'test-api-token',
	STATUS_MANUAL_INCIDENT_ORIGIN: 'https://status.example.com',
	STATUS_INCIDENT_EVENT_SECRET: 'test-status-token',
	USAGE_EVENTS: { writeDataPoint() {} },
} as unknown as Env
const analytics =
	'https://cloudflare.example.com/client/v4/accounts/test-account/analytics_engine/sql'
const provider =
	'https://cloudflare.example.com/client/v4/accounts/test-account/email/sending/send'
const statusLookup =
	'https://status.example.com/__maintenance/incident-window/manual/3'
const serverOptions = { onUnhandledFrame: 'bypass' as const }
const adminEmail = 'operator@example.com'
const stableId = testStableUserIdFromEmail(adminEmail)
const readerEmail = 'reader@example.com'
const suppressedEmail = 'suppressed@example.com'
const optedOutEmail = 'opted-out@example.com'
const db = env.APP_DB
const now = Date.now()
const windowStart = new Date(now - 20 * 60_000).toISOString()
const windowEnd = new Date(now - 10 * 60_000).toISOString()
const componentWindow = {
	components: ['package_execution'],
	windowStart,
	windowEnd,
}
const copy = {
	subject: 'Service incident',
	bodyMarkdown: '## Restored\n\n[Status](https://status.example.com)',
}

function context(admin = true, overrides: Partial<Env> = {}) {
	return {
		env: { ...sandbox, ...overrides },
		callerContext: createMcpCallerContext({
			baseUrl: 'https://example.com',
			source: { kind: 'mcp-oauth' },
			user: {
				userId: personIdFromStored(stableId),
				email: adminEmail,
				displayName: 'Operator',
				roles: admin ? ['admin'] : [],
			},
		}),
	}
}

beforeAll(async () => {
	await applyD1Migrations(db, bindings.TEST_MIGRATIONS)
	await applyD1Migrations(env.AUDIT_DB, bindings.TEST_AUDIT_MIGRATIONS)
	for (const [username, email] of Object.entries({
		operator: adminEmail,
		reader: readerEmail,
		suppressed: suppressedEmail,
		optedout: optedOutEmail,
	}))
		await seedAccount({ db, username, email })
	await db
		.prepare(`INSERT INTO email_recipient_suppressions
		(recipient, hard_bounce_count, suppressed_at, last_status, last_hard_bounce_at, created_at, updated_at)
		VALUES (?, 3, ?, 'bounced', ?, ?, ?)`)
		.bind(suppressedEmail, windowStart, windowStart, windowStart, windowStart)
		.run()
	await db
		.prepare(`INSERT INTO notification_preferences (user_id, kind, channel, enabled, source, updated_at)
		VALUES (?, 'newsletter', 'email', 0, 'settings', ?)`)
		.bind(testStableUserIdFromEmail(optedOutEmail), windowStart)
		.run()
})

test('resolves deduplicated observed evidence by status ID, excludes suppression and does not return identities', async () => {
	using _server = createMswWorkerServer(
		[
			http.get(statusLookup, ({ request }) => {
				expect(request.headers.get('Authorization')).toBe(
					'Bearer test-status-token',
				)
				return HttpResponse.json({
					incident: {
						kind: 'manual',
						id: 3,
						startedAt: windowStart,
						resolvedAt: windowEnd,
						components: ['package_execution'],
					},
				})
			}),
			http.post(analytics, async ({ request }) => {
				const query = await request.text()
				const row = (email: string) => ({
					actor: testStableUserIdFromEmail(email),
					owner: '',
					sampled: 1,
				})
				return HttpResponse.json({
					data: query.includes("blob2 = 'execute'")
						? [row(readerEmail)]
						: [
								row(readerEmail),
								row(suppressedEmail),
								{ actor: 'automation:fixture', owner: stableId, sampled: 1 },
							],
				})
			}),
		],
		serverOptions,
	)
	const result = await resolve.handler(
		{ incident: { kind: 'manual', id: '3' } },
		context(),
	)
	expect(result).toMatchObject({
		mode: 'affected',
		incidentKey: 'manual:3',
		fallbackReason: null,
		totalRecipients: 1,
		suppressedCount: 1,
		countsBySource: {
			failedPackageRuns: 2,
			executeErrors: 1,
			tokenAuthFailures: 0,
		},
		coverage: {
			failedPackageRuns: 'observed',
			executeErrors: 'observed',
			tokenAuthFailures: 'not_applicable',
		},
	})
	expect(result.audienceId).toMatch(/^[a-f0-9-]{36}$/)
	expect(JSON.stringify(result)).not.toContain('@example.com')
	expect(JSON.stringify(result)).not.toContain(
		testStableUserIdFromEmail(readerEmail),
	)
})

test('reports unavailable and historical auth coverage and explicit all-active fallback', async () => {
	const missing = await resolve.handler(
		componentWindow,
		context(true, { CLOUDFLARE_API_TOKEN: '' }),
	)
	expect(missing).toMatchObject({
		mode: 'all_active_users',
		fallbackReason: expect.stringContaining('unavailable'),
		suppressedCount: 1,
	})
	await env.AUDIT_DB.prepare(`INSERT INTO audit_events (category, action, result, email_hash, timestamp)
		VALUES ('auth', 'mcp_token_rejected', 'failure', ?, ?)`)
		.bind(
			await sha256Hex(readerEmail),
			new Date(Date.parse(windowStart) + 1000).toISOString(),
		)
		.run()
	await env.AUDIT_DB.prepare(`INSERT INTO audit_events (category, action, result, reason, email_hash, timestamp)
		VALUES ('auth', 'mcp_token_rejected', 'failure', 'unidentified_grant:no_org_binding', ?, ?)`)
		.bind(
			await sha256Hex(testStableUserIdFromEmail(adminEmail)),
			new Date(Date.parse(windowStart) + 1000).toISOString(),
		)
		.run()
	using _server = createMswWorkerServer(
		[http.post(analytics, () => HttpResponse.json({ data: [] }))],
		serverOptions,
	)
	const incomplete = await resolve.handler(
		{ ...componentWindow, components: ['mcp'] },
		context(),
	)
	expect(incomplete).toMatchObject({
		mode: 'all_active_users',
		fallbackReason: expect.stringContaining('incomplete'),
		countsBySource: { tokenAuthFailures: 2 },
		coverage: { tokenAuthFailures: 'incomplete' },
	})
})

test('empty analytics actors resolve org members even when the org ID matches its founder', async () => {
	const founder = 'converted-founder@example.com'
	const founderId = testStableUserIdFromEmail(founder)
	await seedAccount({ db, username: 'converted-founder', email: founder })
	await db.batch([
		db
			.prepare(`INSERT INTO orgs (id, slug, created_at, updated_at)
				VALUES ('new-personal-org', 'new-personal-org', ?, ?)`)
			.bind(windowStart, windowStart),
		db
			.prepare(`UPDATE users SET personal_org_id = 'new-personal-org'
				WHERE stable_user_id = ? AND deleted_at IS NULL`)
			.bind(founderId),
		db
			.prepare(`UPDATE org_memberships SET created_at = ?
				WHERE org_id = ? AND user_id = ?`)
			.bind(windowStart, founderId, founderId),
		db
			.prepare(`INSERT INTO org_memberships (org_id, user_id, role, created_at)
				VALUES (?, ?, 'member', ?)`)
			.bind(founderId, testStableUserIdFromEmail(readerEmail), windowStart),
	])
	using _server = createMswWorkerServer(
		[
			http.post(analytics, async ({ request }) => {
				const query = await request.text()
				return HttpResponse.json({
					data: query.includes("blob2 = 'execute'")
						? [{ actor: founderId, owner: founderId, sampled: 1 }]
						: [
								{ actor: '', owner: founderId, sampled: 1 },
								{
									actor: `automation:${stableId}`,
									owner: stableId,
									sampled: 1,
								},
							],
				})
			}),
		],
		serverOptions,
	)
	expect(
		await resolve.handler(
			{ ...componentWindow, incidentKey: 'converted-org-automation' },
			context(),
		),
	).toMatchObject({
		mode: 'affected',
		countsBySource: { failedPackageRuns: 2, executeErrors: 1 },
		totalRecipients: 2,
	})
})

test('org evidence includes members through the incident end but excludes later joiners', async () => {
	const day = new Date(now - 86_400_000).toISOString().slice(0, 10)
	const start = `${day}T11:50:00.000Z`
	const end = `${day}T12:00:00.250Z`
	const org = 'incident-membership-window'
	const member = testStableUserIdFromEmail(readerEmail)
	const atEnd = testStableUserIdFromEmail(optedOutEmail)
	await db.batch([
		db
			.prepare(
				'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)',
			)
			.bind(org, org, start, start),
		...[
			[member, `${day} 11:55:00`],
			[atEnd, end],
			[testStableUserIdFromEmail(suppressedEmail), `${day}T12:00:00.251Z`],
			[stableId, `${day} 12:00:01`],
		].map(([userId, joinedAt]) =>
			db
				.prepare(`INSERT INTO org_memberships (org_id, user_id, role, created_at)
					VALUES (?, ?, 'member', ?)`)
				.bind(org, userId, joinedAt),
		),
	])
	using _server = createMswWorkerServer(
		[
			http.post(analytics, () =>
				HttpResponse.json({ data: [{ actor: '', owner: org, sampled: 1 }] }),
			),
		],
		serverOptions,
	)
	const result = await resolve.handler(
		{ components: ['jobs'], windowStart: start, windowEnd: end },
		context(),
	)
	expect(result).toMatchObject({
		mode: 'affected',
		countsBySource: { failedPackageRuns: 2 },
		totalRecipients: 2,
	})
	const { results } = await db
		.prepare(`SELECT u.stable_user_id FROM incident_email_audience_recipients r
			JOIN users u ON u.id = r.user_id
			WHERE r.audience_id = ? AND u.deleted_at IS NULL`)
		.bind(result.audienceId)
		.all<{ stable_user_id: string }>()
	expect(results.map((row) => row.stable_user_id).sort()).toEqual(
		[member, atEnd].sort(),
	)
})

test('rejects non-admin callers for both capabilities', async () => {
	await expect(
		resolve.handler(componentWindow, context(false)),
	).rejects.toThrow(/required role "admin"/)
	await expect(
		send.handler({ audienceId: crypto.randomUUID(), ...copy }, context(false)),
	).rejects.toThrow(/required role "admin"/)
})

test('audits sanitized evidence query failures without recording the provider error', async () => {
	const privateDetail = 'Fixture analytics error with reader@example.com'
	using _server = createMswWorkerServer(
		[
			http.post(analytics, () =>
				HttpResponse.text(privateDetail, { status: 403 }),
			),
		],
		serverOptions,
	)
	const result = await resolve.handler(
		{ ...componentWindow, incidentKey: 'evidence-query-failure' },
		context(),
	)
	expect(result).toMatchObject({
		mode: 'all_active_users',
		fallbackReason: 'Required incident evidence is unavailable.',
		coverage: {
			failedPackageRuns: 'unavailable',
			executeErrors: 'unavailable',
		},
	})
	expect(JSON.stringify(result)).not.toContain(readerEmail)
	const audit = await env.AUDIT_DB.prepare(`
		SELECT reason FROM audit_events
		WHERE action = 'adminIncidentAudienceResolve' AND result = 'success'
			AND instr(reason, ?) = 1
	`)
		.bind(result.incidentKey + ';')
		.first<{ reason: string }>()
	expect(audit?.reason).toContain(
		'runs_coverage=unavailable;execute_coverage=unavailable',
	)
	expect(audit?.reason).toContain(
		'fallback=Required incident evidence is unavailable.',
	)
	expect(audit?.reason).not.toContain(readerEmail)
})

test('rejects missing and expired audiences without sending', async () => {
	await expect(
		send.handler({ audienceId: crypto.randomUUID(), ...copy }, context()),
	).rejects.toThrow('missing or expired')
	const audience = await resolve.handler(
		{ ...componentWindow, selfOnly: true },
		context(),
	)
	await db
		.prepare('UPDATE incident_email_audiences SET expires_at = ? WHERE id = ?')
		.bind(windowStart, audience.audienceId)
		.run()
	await expect(
		send.handler(
			{ ...copy, audienceId: audience.audienceId, confirm: true },
			context(),
		),
	).rejects.toThrow('missing or expired')
})

test('self-only dry-run, explicit single send and cross-audience idempotency', async () => {
	const notify = vi.fn(async () =>
		HttpResponse.json({
			success: true,
			result: { message_id: 'fixture-self' },
		}),
	)
	using _server = createMswWorkerServer(
		[http.post(provider, notify)],
		serverOptions,
	)
	const args = {
		...componentWindow,
		selfOnly: true,
		fallbackMode: 'all_active_users',
		incidentKey: 'verify',
	}
	const first = await resolve.handler(args, context())
	expect(first).toMatchObject({
		mode: 'affected',
		totalRecipients: 1,
		fallbackReason: null,
		incidentKey: expect.stringMatching(/^self-verify:/),
	})
	const input = { ...copy, audienceId: first.audienceId }
	const preview = await send.handler(input, context())
	expect(preview).toMatchObject({
		dryRun: true,
		remainingCount: 1,
		alreadySentCount: 0,
		preview: {
			html: expect.stringContaining('<h2'),
			text: expect.stringContaining('Restored'),
		},
	})
	expect(JSON.stringify(preview)).not.toContain(adminEmail)
	expect(notify).not.toHaveBeenCalled()
	const next = await resolve.handler(args, context())
	expect(next.audienceId).not.toBe(first.audienceId)
	expect(next.incidentKey).toBe(first.incidentKey)
	const outcomes = await Promise.allSettled([
		send.handler({ ...input, confirm: true }, context()),
		send.handler(
			{ ...input, audienceId: next.audienceId, confirm: true },
			context(),
		),
	])
	expect(outcomes).toContainEqual(
		expect.objectContaining({
			value: expect.objectContaining({ sentCount: 1 }),
		}),
	)
	await expect(
		send.handler({ ...input, confirm: true }, context()),
	).rejects.toThrow('No remaining eligible recipients')
	expect(notify).toHaveBeenCalledTimes(1)
	expect(mocks.packageEvent).not.toHaveBeenCalled()
})

test('honors optional opt-outs as transactional, updates suppression at send time, and preserves unknown on provider failure', async () => {
	const notify = vi.fn(async () =>
		HttpResponse.json(
			{
				success: false,
				errors: [
					{ message: 'fixture transport error with reader@example.com' },
				],
			},
			{ status: 503 },
		),
	)
	using _server = createMswWorkerServer(
		[
			http.post(analytics, () =>
				HttpResponse.json({
					data: [readerEmail, optedOutEmail, suppressedEmail].map((email) => ({
						actor: testStableUserIdFromEmail(email),
						owner: '',
						sampled: 1,
					})),
				}),
			),
			http.post(provider, notify),
		],
		serverOptions,
	)
	const args = { ...componentWindow, incidentKey: 'ambiguous' }
	const first = await resolve.handler(args, context())
	expect(first).toMatchObject({ totalRecipients: 2, suppressedCount: 1 })
	await db
		.prepare(
			'UPDATE users SET suspended_at = ? WHERE email = ? AND deleted_at IS NULL',
		)
		.bind(windowStart, readerEmail)
		.run()
	try {
		const result = await send.handler(
			{ ...copy, audienceId: first.audienceId, confirm: true },
			context(),
		)
		expect(result).toMatchObject({
			unknownCount: 1,
			inFlightOrUnknownCount: 1,
			remainingCount: 0,
		})
		const later = await resolve.handler(args, context())
		await expect(
			send.handler(
				{ ...copy, audienceId: later.audienceId, confirm: true },
				context(),
			),
		).rejects.toThrow('No remaining eligible recipients')
		expect(notify).toHaveBeenCalledTimes(1)
		const audit =
			await env.AUDIT_DB.prepare(`SELECT reason, email_hash FROM audit_events
			WHERE action = 'adminIncidentEmailSend' AND result = 'success' ORDER BY id DESC LIMIT 1`).first()
		expect(audit).toMatchObject({
			reason: expect.stringContaining('unknown=1'),
			email_hash: await sha256Hex(adminEmail),
		})
		expect(JSON.stringify(audit)).not.toContain('@example.com')
		expect(JSON.stringify(audit)).not.toContain(copy.subject)
	} finally {
		await db
			.prepare(
				'UPDATE users SET suspended_at = NULL WHERE email = ? AND deleted_at IS NULL',
			)
			.bind(readerEmail)
			.run()
	}
})

test('rate limiting is definite and can be retried after quota is available', async () => {
	const day = systemEmailDayKey()
	const notify = vi.fn(async () =>
		HttpResponse.json({
			success: true,
			result: { message_id: 'fixture-quota' },
		}),
	)
	using _server = createMswWorkerServer(
		[http.post(provider, notify)],
		serverOptions,
	)
	const audience = await resolve.handler(
		{ ...componentWindow, incidentKey: 'quota', selfOnly: true },
		context(),
	)
	await db
		.prepare(`INSERT INTO system_email_daily_counters (local_part, day, count, updated_at)
		VALUES ('send:kody', ?, ?, ?) ON CONFLICT(local_part, day) DO UPDATE SET count = excluded.count`)
		.bind(day, systemEmailLimits.maxSendsPerDay, windowStart)
		.run()
	const input = { ...copy, audienceId: audience.audienceId, confirm: true }
	expect(await send.handler(input, context())).toMatchObject({
		rateLimited: true,
		failedCount: 1,
		remainingCount: 1,
	})
	expect(notify).not.toHaveBeenCalled()
	await db
		.prepare(
			`DELETE FROM system_email_daily_counters WHERE local_part = 'send:kody' AND day = ?`,
		)
		.bind(day)
		.run()
	expect(await send.handler(input, context())).toMatchObject({ sentCount: 1 })
})

test('small batches prioritize unattempted recipients and exclude newly suppressed recipients', async () => {
	const emails = [
		'early-rejected@example.com',
		'early-suppressed@example.com',
		'later-unattempted@example.com',
	]
	for (const email of emails)
		await seedAccount({ db, username: email.split('@')[0]!, email })
	const notify = vi
		.fn(async () =>
			HttpResponse.json({
				success: true,
				result: { message_id: 'fixture-batch' },
			}),
		)
		.mockImplementationOnce(async () =>
			HttpResponse.json(
				{ success: false, errors: [{ message: 'Fixture rejection' }] },
				{ status: 400 },
			),
		)
	using _server = createMswWorkerServer(
		[
			http.post(analytics, () =>
				HttpResponse.json({
					data: emails.map((email) => ({
						actor: testStableUserIdFromEmail(email),
						owner: '',
						sampled: 1,
					})),
				}),
			),
			http.post(provider, notify),
		],
		serverOptions,
	)
	const audience = await resolve.handler(
		{ ...componentWindow, incidentKey: 'small-batch' },
		context(),
	)
	expect(audience.totalRecipients).toBe(3)
	const input = {
		...copy,
		audienceId: audience.audienceId,
		confirm: true,
		batchLimit: 1,
	}
	expect(await send.handler(input, context())).toMatchObject({
		failedCount: 1,
		remainingCount: 3,
	})
	await db
		.prepare(`INSERT INTO email_recipient_suppressions
		(recipient, hard_bounce_count, suppressed_at, last_status, last_hard_bounce_at, created_at, updated_at)
		VALUES (?, 3, ?, 'bounced', ?, ?, ?)`)
		.bind(emails[1], windowStart, windowStart, windowStart, windowStart)
		.run()
	expect(
		await send.handler({ ...input, confirm: false }, context()),
	).toMatchObject({ remainingCount: 2 })
	expect(await send.handler(input, context())).toMatchObject({
		sentCount: 1,
		remainingCount: 1,
	})
	const deliveries = await db
		.prepare(`SELECT u.email, d.status FROM incident_email_deliveries d
		JOIN users u ON u.id = d.user_id WHERE d.incident_key = ? ORDER BY d.user_id`)
		.bind(audience.incidentKey)
		.all()
	expect(deliveries.results).toEqual([
		{ email: emails[0], status: 'failed' },
		{ email: emails[2], status: 'sent' },
	])
	expect(await send.handler(input, context())).toMatchObject({
		sentCount: 1,
		remainingCount: 0,
	})
	expect(notify).toHaveBeenCalledTimes(3)
})

test('lookup and pre-provider failures do not strand a pending delivery', async () => {
	const notify = vi.fn(async () =>
		HttpResponse.json({
			success: true,
			result: { message_id: 'fixture-recovered' },
		}),
	)
	using _server = createMswWorkerServer(
		[http.post(provider, notify)],
		serverOptions,
	)
	const audience = await resolve.handler(
		{ ...componentWindow, incidentKey: 'lookup-failure', selfOnly: true },
		context(),
	)
	const withQueryFailure = (query: string) =>
		context(true, {
			APP_DB: new Proxy(db, {
				get(target, property, receiver) {
					if (property === 'prepare') {
						return (statement: string) => {
							if (statement.includes(query))
								throw new Error('Fixture D1 failure')
							return target.prepare(statement)
						}
					}
					const value = Reflect.get(target, property, receiver)
					return typeof value === 'function' ? value.bind(target) : value
				},
			}),
		})
	const readDelivery = () =>
		db
			.prepare(
				'SELECT status FROM incident_email_deliveries WHERE incident_key = ?',
			)
			.bind(audience.incidentKey)
			.first()
	const input = { ...copy, audienceId: audience.audienceId, confirm: true }
	await expect(
		send.handler(input, withQueryFailure('SELECT u.email FROM users u')),
	).rejects.toThrow('Incident email request could not complete')
	expect(await readDelivery()).toBeNull()
	expect(
		await send.handler(
			input,
			withQueryFailure('INSERT INTO system_email_daily_counters'),
		),
	).toMatchObject({
		failedCount: 1,
		remainingCount: 1,
		inFlightOrUnknownCount: 0,
	})
	expect(await readDelivery()).toEqual({ status: 'failed' })
	expect(notify).not.toHaveBeenCalled()
	expect(await send.handler(input, context())).toMatchObject({
		sentCount: 1,
		remainingCount: 0,
	})
	expect(notify).toHaveBeenCalledTimes(1)
})
