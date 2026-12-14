import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { ensureUsersTestSchema } from '#worker/users-test-schema.ts'
import {
	assignAdminRole,
	ensureRbacTestSchema,
	seedAccount,
} from '#worker/test-support/workers-seed.ts'
import {
	AccountSuspendedError,
	accountSuspendedMessage,
} from '#worker/account/account-suspension.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { resolveBackgroundMcpUser } from './background-mcp-user.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	backgroundTeamOrgBinding,
	deriveRequestContext,
	inheritRequest,
} from '#worker/request-context/request-context.ts'
import { resolveScheduledJobRunRequest } from '#worker/jobs/execution-safety.ts'
import {
	packageOwnerEntitlementEmail,
	resolvePackageOwnerContext,
} from '#worker/package-registry/package-owner.ts'

async function withoutBlankStampFallback(run: () => Promise<void>) {
	const key = Symbol.for('kody.blankPersonalOrgIdFallback')
	const store = globalThis as Record<symbol, unknown>
	const previous = store[key]
	store[key] = false
	try {
		await run()
	} finally {
		store[key] = previous
	}
}

test('resolveBackgroundMcpUser loads admin roles only for assigned accounts', async () => {
	await ensureUsersTestSchema({ db: env.APP_DB })
	await ensureRbacTestSchema(env.APP_DB)

	const adminEmail = `bg-admin-${crypto.randomUUID()}@example.com`
	const adminStableUserId = testStableUserIdFromEmail(adminEmail)
	const adminAccountId = await seedAccount({
		db: env.APP_DB,
		email: adminEmail,
		username: `bgadmin-${crypto.randomUUID().slice(0, 8)}`,
		stableUserId: adminStableUserId,
		plan: 'max',
	})
	await assignAdminRole({ db: env.APP_DB, userId: adminAccountId })

	const admin = await resolveBackgroundMcpUser(env.APP_DB, adminStableUserId)
	expect(admin).toMatchObject({
		userId: adminStableUserId,
		email: adminEmail,
		roles: expect.arrayContaining(['admin']),
	})

	const userEmail = `bg-user-${crypto.randomUUID()}@example.com`
	const userStableUserId = testStableUserIdFromEmail(userEmail)
	await seedAccount({
		db: env.APP_DB,
		email: userEmail,
		username: `bguser-${crypto.randomUUID().slice(0, 8)}`,
		stableUserId: userStableUserId,
		plan: 'max',
	})

	const user = await resolveBackgroundMcpUser(env.APP_DB, userStableUserId)
	expect(user.userId).toBe(userStableUserId)
	expect(user.roles ?? []).not.toContain('admin')
	expect(user[backgroundTeamOrgBinding]).toBeUndefined()
})

test('resolveBackgroundMcpUser fails closed for suspended accounts and recovers after unsuspend', async () => {
	await ensureUsersTestSchema({ db: env.APP_DB })
	await ensureRbacTestSchema(env.APP_DB)

	const email = `bg-suspended-${crypto.randomUUID()}@example.com`
	const stableUserId = testStableUserIdFromEmail(email)
	await seedAccount({
		db: env.APP_DB,
		email,
		username: `bgsusp-${crypto.randomUUID().slice(0, 8)}`,
		stableUserId,
		plan: 'max',
	})
	const setSuspendedAt = async (suspendedAt: string | null) =>
		await env.APP_DB.prepare(
			`UPDATE users SET suspended_at = ? WHERE stable_user_id = ?`,
		)
			.bind(suspendedAt, stableUserId)
			.run()

	await setSuspendedAt(new Date().toISOString())
	const error = await resolveBackgroundMcpUser(env.APP_DB, stableUserId).catch(
		(caught: unknown) => caught,
	)
	expect(error).toBeInstanceOf(AccountSuspendedError)
	expect(error).toMatchObject({
		code: 'account_suspended',
		message: accountSuspendedMessage,
	})

	// Rejections are not cached, so lifting the suspension resumes at once.
	await setSuspendedAt(null)
	await expect(
		resolveBackgroundMcpUser(env.APP_DB, stableUserId),
	).resolves.toMatchObject({ userId: stableUserId, email })
})

test('resolveBackgroundMcpUser treats a live team org as the background owner', async () => {
	await ensureUsersTestSchema({ db: env.APP_DB })
	await ensureOrgsTestSchema(env.APP_DB)
	const orgId = testStableUserIdFromEmail(
		`bg-org-${crypto.randomUUID()}@example.com`,
	)
	const slug = `bg-org-${crypto.randomUUID().slice(0, 8)}`
	const now = new Date().toISOString()
	await env.APP_DB.prepare(
		`INSERT INTO orgs (id, slug, display_name, plan, created_at, updated_at)
		 VALUES (?, ?, ?, 'free', ?, ?)`,
	)
		.bind(orgId, slug, 'Write Lease Org', now, now)
		.run()

	const user = await resolveBackgroundMcpUser(env.APP_DB, orgId)
	expect(user).toEqual({
		userId: orgId,
		email: '',
		username: slug,
		displayName: 'Write Lease Org',
		roles: ['user'],
		permissions: [],
		[backgroundTeamOrgBinding]: { org: { id: orgId, slug }, role: 'owner' },
	})
	const caller = createMcpCallerContext({
		baseUrl: 'https://example.com',
		executionOrigin: 'background',
		user,
		source: { kind: 'schedule', jobId: 'job-1' },
	})
	expect(caller.request?.org).toEqual({ id: orgId, slug })
	expect(caller.request?.actor).toBeNull()

	await withoutBlankStampFallback(async () => {
		const org = { id: orgId, slug }
		const enabler = {
			userId: personIdFromStored('webhook-enabler'),
			username: 'enabler',
		}
		const enablement = { id: 'enablement-1', enabler, role: 'member' } as const
		const webhook = deriveRequestContext({
			user,
			source: { kind: 'webhook', sourceId: 'hook-1', enablement },
		})
		expect(webhook).toMatchObject({
			org,
			actor: enabler,
			membership: { role: 'member' },
			credential: { kind: 'webhook', orgId },
		})

		const publish = createMcpCallerContext({
			baseUrl: 'https://example.com',
			executionOrigin: 'background',
			user,
			source: inheritRequest(webhook),
		})
		expect(publish.request).toMatchObject({
			org,
			actor: enabler,
			membership: { role: 'member' },
		})
		expect(publish.user?.personalOrgId).toBeUndefined()
		const owner = await resolvePackageOwnerContext(env, {
			user: publish.user!,
			request: publish.request!,
		})
		expect(owner).toMatchObject({
			ownerUserId: orgId,
			ownerScope: slug,
			actorPersonalOrgId: null,
		})
		expect(packageOwnerEntitlementEmail(owner)).toBeNull()
		const { [backgroundTeamOrgBinding]: _binding, ...unstamped } = user
		await expect(
			resolvePackageOwnerContext(env, {
				user: unstamped,
				request: publish.request!,
			}),
		).rejects.toThrow(/Missing stamped personalOrgId/)

		const storedJobUser: typeof user = JSON.parse(JSON.stringify(user))
		expect(storedJobUser[backgroundTeamOrgBinding]).toBeUndefined()
		const jobRequest = resolveScheduledJobRunRequest({
			callerContext: { ...caller, user: storedJobUser },
			source: { kind: 'schedule', jobId: 'job-1', enablement },
			orgBinding: user[backgroundTeamOrgBinding],
		})
		expect(jobRequest).toMatchObject({
			org,
			actor: enabler,
			membership: { role: 'member' },
			credential: { kind: 'schedule', orgId },
		})
	})
})

test('background person callers still require a personal org stamp', async () => {
	await ensureUsersTestSchema({ db: env.APP_DB })
	const email = `bg-unstamped-${crypto.randomUUID()}@example.com`
	const stableUserId = testStableUserIdFromEmail(email)
	await seedAccount({
		db: env.APP_DB,
		email,
		username: `bgunstamped-${crypto.randomUUID().slice(0, 8)}`,
		stableUserId,
		plan: 'max',
	})
	await env.APP_DB.prepare(
		`UPDATE users SET personal_org_id = '' WHERE stable_user_id = ?`,
	)
		.bind(stableUserId)
		.run()

	await withoutBlankStampFallback(async () => {
		await expect(
			resolveBackgroundMcpUser(env.APP_DB, stableUserId),
		).rejects.toThrow(/Missing users\.personal_org_id/)
		expect(() =>
			deriveRequestContext({
				user: { userId: personIdFromStored(stableUserId) },
				source: { kind: 'schedule', jobId: 'job-1' },
			}),
		).toThrow(/Missing stamped personalOrgId/)
	})
})

test('resolveBackgroundMcpUser fails closed for a missing owner and a deleted, deleting, or suspended org', async () => {
	await ensureUsersTestSchema({ db: env.APP_DB })
	await ensureOrgsTestSchema(env.APP_DB)
	const missingId = testStableUserIdFromEmail(
		`bg-missing-${crypto.randomUUID()}@example.com`,
	)
	await expect(resolveBackgroundMcpUser(env.APP_DB, missingId)).rejects.toThrow(
		`Background MCP user was not found: ${missingId}`,
	)

	const now = new Date().toISOString()
	const insertOrg = async (
		suffix: string,
		fields: {
			deleted_at?: string
			deleting_at?: string
			suspended_at?: string
		},
	) => {
		const orgId = testStableUserIdFromEmail(
			`bg-${suffix}-${crypto.randomUUID()}@example.com`,
		)
		await env.APP_DB.prepare(
			`INSERT INTO orgs (id, slug, plan, deleted_at, deleting_at, suspended_at, created_at, updated_at)
			 VALUES (?, ?, 'free', ?, ?, ?, ?, ?)`,
		)
			.bind(
				orgId,
				`bg-${suffix}-${crypto.randomUUID().slice(0, 8)}`,
				fields.deleted_at ?? null,
				fields.deleting_at ?? null,
				fields.suspended_at ?? null,
				now,
				now,
			)
			.run()
		return orgId
	}

	const deletedId = await insertOrg('deleted-org', { deleted_at: now })
	await expect(resolveBackgroundMcpUser(env.APP_DB, deletedId)).rejects.toThrow(
		`Background MCP user was not found: ${deletedId}`,
	)

	const deletingId = await insertOrg('deleting-org', { deleting_at: now })
	await expect(
		resolveBackgroundMcpUser(env.APP_DB, deletingId),
	).rejects.toThrow(`Background MCP user was not found: ${deletingId}`)

	const suspendedId = await insertOrg('suspended-org', { suspended_at: now })
	const suspendedError = await resolveBackgroundMcpUser(
		env.APP_DB,
		suspendedId,
	).catch((caught: unknown) => caught)
	expect(suspendedError).toBeInstanceOf(AccountSuspendedError)
	expect(suspendedError).toMatchObject({
		code: 'account_suspended',
		message: accountSuspendedMessage,
	})
})

test('resolveBackgroundMcpUser does not fall through a deleting or deleted person to a leftover personal org', async () => {
	await ensureUsersTestSchema({ db: env.APP_DB })
	await ensureOrgsTestSchema(env.APP_DB)
	const deletingEmail = `bg-deleting-${crypto.randomUUID()}@example.com`
	const deletingId = testStableUserIdFromEmail(deletingEmail)
	await seedAccount({
		db: env.APP_DB,
		email: deletingEmail,
		username: `bgdel-${crypto.randomUUID().slice(0, 8)}`,
		stableUserId: deletingId,
		plan: 'max',
	})
	const deletedEmail = `bg-deleted-${crypto.randomUUID()}@example.com`
	const deletedId = testStableUserIdFromEmail(deletedEmail)
	await seedAccount({
		db: env.APP_DB,
		email: deletedEmail,
		username: `bgdead-${crypto.randomUUID().slice(0, 8)}`,
		stableUserId: deletedId,
		plan: 'max',
	})
	const now = new Date().toISOString()
	await env.APP_DB.prepare(
		`UPDATE users SET deleting_at = ? WHERE stable_user_id = ?`,
	)
		.bind(now, deletingId)
		.run()
	await env.APP_DB.prepare(
		`UPDATE users SET deleted_at = ? WHERE stable_user_id = ?`,
	)
		.bind(now, deletedId)
		.run()

	await expect(
		resolveBackgroundMcpUser(env.APP_DB, deletingId),
	).rejects.toThrow(`Background MCP user was not found: ${deletingId}`)
	await expect(resolveBackgroundMcpUser(env.APP_DB, deletedId)).rejects.toThrow(
		`Background MCP user was not found: ${deletedId}`,
	)
})
