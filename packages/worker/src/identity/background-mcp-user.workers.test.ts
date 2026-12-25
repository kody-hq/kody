import { env } from 'cloudflare:workers'
import { expect, test, vi } from 'vitest'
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
import {
	createMcpCallerContext,
	createMcpCallerContextWire,
	parseMcpCallerContext,
	parseMcpCallerContextWire,
} from '#mcp/context.ts'
import { resolveBackgroundMcpUser } from './background-mcp-user.ts'
import { createCountingD1 } from '#worker/test-support/counting-d1.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	backgroundTeamOrgBinding,
	deriveRequestContext,
	getBackgroundTeamOrgBinding,
	inheritRequest,
	requestLineage,
} from '#worker/request-context/request-context.ts'
import { resolveScheduledJobRunRequestForOwner } from '#worker/jobs/execution-safety.ts'
import {
	packageOwnerEntitlementEmail,
	resolvePackageOwnerContext,
} from '#worker/package-registry/package-owner.ts'
import { durablePublishWorkflowCode } from '#worker/package-runtime/durable-publish-result.ts'
import {
	DynamicCallableWorkflowBase,
	type DynamicCallableWorkflowPayload,
} from '#worker/package-runtime/package-workflows.ts'
import { entitySourcesTableSql } from '#worker/repo/entity-sources-test-schema.ts'
import { executionContextsFlagKey } from '#worker/execution-contexts/flag.ts'
import {
	buildProvidersFlagKey,
	publishOffloadFlagKey,
} from '#universal/feature-flags/registry.ts'
import type * as ArtifactFile from '#worker/repo/artifact-file.ts'

vi.mock('#worker/repo/artifact-file.ts', async (importOriginal) => ({
	...(await importOriginal<typeof ArtifactFile>()),
	readArtifactFileAtCommit: async () =>
		new TextEncoder().encode(
			JSON.stringify({
				name: '@fixture/demo',
				exports: { '.': './index.ts' },
				kody: {
					id: 'demo',
					description: 'Publish fixture',
					publish: { execution: { context: 'cloud' } },
				},
			}),
		),
}))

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
		const wireInput = {
			baseUrl: 'https://example.com',
			executionOrigin: 'background',
			user,
		} as const
		const serialized = JSON.parse(
			JSON.stringify(createMcpCallerContextWire(wireInput)),
		)
		const parsed = parseMcpCallerContextWire(serialized)
		expect(parsed.orgBinding).toEqual({ org, role: 'owner' })
		expect(getBackgroundTeamOrgBinding(parsed.user)).toBeUndefined()
		expect(parsed.user?.personalOrgId).toBeUndefined()
		expect(
			parseMcpCallerContext(serialized, { kind: 'schedule', jobId: 'job-1' })
				.request,
		).toMatchObject({ org, actor: null })
		expect(
			createMcpCallerContextWire({
				...wireInput,
				orgBinding: { org, role: 'member' },
			}).orgBinding,
		).toEqual({ org, role: 'member' })
		const enabler = {
			userId: personIdFromStored('webhook-enabler'),
			username: 'enabler',
		}
		const enablement = { id: 'enablement-1', enabler, role: 'member' } as const
		await env.APP_DB.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
			.bind(orgId, enabler.userId, now)
			.run()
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
		const jobRequest = await resolveScheduledJobRunRequestForOwner({
			db: env.APP_DB,
			ownerId: ownerIdFromStored(orgId),
			callerContext: { ...caller, user: storedJobUser },
			source: { kind: 'schedule', jobId: 'job-1', enablement },
		})
		expect(jobRequest).toMatchObject({
			org,
			actor: enabler,
			membership: { role: 'member' },
			credential: { kind: 'schedule', orgId },
		})
		await expect(
			resolveScheduledJobRunRequestForOwner({
				db: env.APP_DB,
				ownerId: ownerIdFromStored(orgId),
				callerContext: null,
				source: { kind: 'schedule', jobId: 'job-1', enablement },
			}),
		).resolves.toEqual(jobRequest)
	})
})

async function expectTeamPublishRoute(
	offloadEnabled: boolean,
	providersEnabled: boolean,
) {
	const db = env.APP_DB
	await ensureUsersTestSchema({
		db,
		columns: ['email_verified_at'],
	})
	await ensureOrgsTestSchema(db)
	const email = `bg-publish-${crypto.randomUUID()}@example.com`
	const personId = testStableUserIdFromEmail(email)
	const username = `publisher-${crypto.randomUUID().slice(0, 8)}`
	await seedAccount({
		db,
		email,
		username,
		stableUserId: personId,
		plan: 'max',
	})
	const orgId = ownerIdFromStored(crypto.randomUUID())
	const slug = `team-${crypto.randomUUID().slice(0, 8)}`
	const sourceId = crypto.randomUUID()
	const packageId = crypto.randomUUID()
	const now = new Date().toISOString()
	await db.prepare(entitySourcesTableSql).run()
	await db.batch([
		db
			.prepare(
				`INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)`,
			)
			.bind(orgId, slug, now, now),
		db
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)`,
			)
			.bind(orgId, personId, now),
		db
			.prepare(`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, created_at, updated_at)
			VALUES (?, ?, 'package', ?, 'repo-1', ?, ?)`)
			.bind(sourceId, orgId, packageId, now, now),
	])
	await db.batch([
		db.prepare(
			`CREATE TABLE IF NOT EXISTS feature_flags (key TEXT PRIMARY KEY, enabled INTEGER, rollout_percent INTEGER, audience TEXT)`,
		),
		db.prepare(
			`CREATE TABLE IF NOT EXISTS feature_flag_org_overrides (flag_key TEXT, org_id TEXT, enabled INTEGER)`,
		),
		db.prepare(
			`CREATE TABLE IF NOT EXISTS feature_flag_user_overrides (flag_key TEXT, user_id INTEGER, enabled INTEGER)`,
		),
	])
	for (const flag of [
		...(offloadEnabled
			? [executionContextsFlagKey, publishOffloadFlagKey]
			: []),
		...(providersEnabled ? [buildProvidersFlagKey] : []),
	]) {
		await db
			.prepare(
				`INSERT INTO feature_flag_user_overrides (flag_key,user_id,enabled) SELECT ?,id,1 FROM users WHERE stable_user_id=?`,
			)
			.bind(flag, personId)
			.run()
	}
	const lineage = requestLineage(
		deriveRequestContext({
			user: { userId: personIdFromStored(personId), username },
			orgBinding: { org: { id: orgId, slug }, role: 'admin' },
			source: { kind: 'cli' },
		}),
	)
	const payload = {
		version: 3,
		sourceType: 'inline',
		userId: orgId,
		packageContext: { packageId, kodyId: 'demo', sourceId },
		workflowName: 'packagePublishExternalPush',
		code: durablePublishWorkflowCode,
		idempotencyKey: 'test-publish-route',
		runAt: now,
		planDate: null,
		params: { package_id: packageId, baseline_published_commit: null },
		lineage,
		enqueuedCommit: 'a'.repeat(40),
	} satisfies DynamicCallableWorkflowPayload
	const route = DynamicCallableWorkflowBase.prototype as unknown as {
		withRoutedPublishBuild(
			this: { env: Env },
			payload: DynamicCallableWorkflowPayload,
			step: {
				do(
					name: string,
					config: unknown,
					callback: () => Promise<unknown>,
				): Promise<unknown>
			},
		): Promise<DynamicCallableWorkflowPayload>
	}
	await withoutBlankStampFallback(async () => {
		const routed = await route.withRoutedPublishBuild.call(
			{ env },
			JSON.parse(JSON.stringify(payload)),
			{
				async do(name, _config, callback) {
					expect(name).toBe('route publish build')
					return await callback()
				},
			},
		)
		if (providersEnabled)
			expect(routed.params?.publish_build_contract).toMatchObject({
				version: 1,
				builder: 'cloud',
				packageId,
				commit: payload.enqueuedCommit,
			})
		else expect(routed.params?.publish_build_contract).toBeUndefined()
		expect(routed.params?.publish_build_routing).toMatchObject({
			reason: offloadEnabled ? 'bound_cloud' : 'flags_off',
		})
	})
}

test.each([
	[false, false],
	[true, false],
	[true, true],
	[false, true],
] as const)(
	'team publish routes serialized lineage (offload: %s, providers: %s)',
	expectTeamPublishRoute,
)

test('scheduled job attribution reloads the live stamp for a legacy person caller', async () => {
	const db = env.APP_DB
	await ensureUsersTestSchema({ db })
	const email = `bg-job-person-${crypto.randomUUID()}@example.com`
	const stableUserId = testStableUserIdFromEmail(email)
	const username = `bgjob-${crypto.randomUUID().slice(0, 8)}`
	await seedAccount({ db, email, username, stableUserId })
	const personalOrgId = ownerIdFromStored(
		testStableUserIdFromEmail(`bg-job-org-${crypto.randomUUID()}@example.com`),
	)
	await db
		.prepare('UPDATE users SET personal_org_id = ? WHERE stable_user_id = ?')
		.bind(personalOrgId, stableUserId)
		.run()

	const user = {
		userId: personIdFromStored(stableUserId),
		email,
		username,
		displayName: username,
	}
	const callerContext = {
		...createMcpCallerContextWire({
			baseUrl: 'https://example.com',
			executionOrigin: 'background',
			user,
		}),
		user,
	}
	await withoutBlankStampFallback(async () => {
		await expect(
			resolveScheduledJobRunRequestForOwner({
				db,
				ownerId: ownerIdFromStored(stableUserId),
				callerContext,
				source: {
					kind: 'schedule',
					jobId: 'job-1',
					enablement: {
						id: 'enablement-1',
						enabler: { userId: user.userId, username },
						role: 'owner',
					},
				},
			}),
		).resolves.toMatchObject({
			org: { id: personalOrgId, slug: username },
			actor: { userId: user.userId, username },
			membership: { role: 'owner' },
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
		const wire = createMcpCallerContextWire({
			baseUrl: 'https://example.com',
			executionOrigin: 'background',
			user: {
				userId: personIdFromStored(stableUserId),
				email,
				displayName: 'Unstamped person',
			},
		})
		expect(wire.orgBinding).toBeNull()
		await expect(
			resolveScheduledJobRunRequestForOwner({
				db: env.APP_DB,
				ownerId: ownerIdFromStored(stableUserId),
				callerContext: { ...wire, user: wire.user! },
				source: { kind: 'schedule', jobId: 'job-1' },
			}),
		).rejects.toThrow(/Missing users\.personal_org_id/)
		expect(() =>
			parseMcpCallerContext(JSON.parse(JSON.stringify(wire)), {
				kind: 'schedule',
				jobId: 'job-1',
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

async function seedPersonWithLeftoverOrg(
	state: 'suspended_at' | 'deleting_at' | 'deleted_at' | null,
) {
	const db = env.APP_DB
	const email = `bg-leftover-${crypto.randomUUID()}@example.com`
	const personId = testStableUserIdFromEmail(email)
	const personalOrgId = crypto.randomUUID()
	const username = `bgleft-${crypto.randomUUID().slice(0, 8)}`
	const now = new Date().toISOString()
	await seedAccount({ db, email, username, stableUserId: personId })
	await db
		.prepare(
			`UPDATE users SET personal_org_id = ?${state ? `, ${state} = '${now}'` : ''}
			 WHERE stable_user_id = ?`,
		)
		.bind(personalOrgId, personId)
		.run()
	for (const orgId of [personId, personalOrgId]) {
		await db
			.prepare(
				`INSERT OR IGNORE INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)`,
			)
			.bind(orgId, `leftover-${orgId}`, now, now)
			.run()
	}
	return { email, personId, personalOrgId }
}

async function ensureOwnerSchemas() {
	await ensureUsersTestSchema({ db: env.APP_DB })
	await ensureRbacTestSchema(env.APP_DB)
	await ensureOrgsTestSchema(env.APP_DB)
}

async function seedPeopleWithLeftoverOrgs() {
	return {
		live: await seedPersonWithLeftoverOrg(null),
		suspended: await seedPersonWithLeftoverOrg('suspended_at'),
		deleting: await seedPersonWithLeftoverOrg('deleting_at'),
		deleted: await seedPersonWithLeftoverOrg('deleted_at'),
	}
}

async function expectPersonRowDecides(
	db: D1Database,
	people: Awaited<ReturnType<typeof seedPeopleWithLeftoverOrgs>>,
) {
	const { live, suspended, deleting, deleted } = people
	for (const key of ['personId', 'personalOrgId'] as const) {
		const user = await resolveBackgroundMcpUser(db, live[key])
		expect(user).toMatchObject({
			userId: live.personId,
			email: live.email,
			personalOrgId: live.personalOrgId,
		})
		expect(user[backgroundTeamOrgBinding]).toBeUndefined()
		const error = await resolveBackgroundMcpUser(db, suspended[key]).catch(
			(caught: unknown) => caught,
		)
		expect(error).toBeInstanceOf(AccountSuspendedError)
		expect(error).toMatchObject({
			code: 'account_suspended',
			message: accountSuspendedMessage,
		})
		for (const gone of [deleting, deleted]) {
			await expect(resolveBackgroundMcpUser(db, gone[key])).rejects.toThrow(
				new Error(`Background MCP user was not found: ${gone[key]}`),
			)
		}
	}
}

test('resolveBackgroundMcpUser lets the person row decide over a leftover live org, with or without the orgs table', async () => {
	await ensureOwnerSchemas()
	const people = await seedPeopleWithLeftoverOrgs()
	await expectPersonRowDecides(env.APP_DB, people)

	// A separate binding, so nothing comes from the cache filled above.
	const { db } = createCountingD1(env.APP_DB)
	await env.APP_DB.prepare('ALTER TABLE orgs RENAME TO orgs_hidden').run()
	try {
		await expectPersonRowDecides(db, people)
		await expect(resolveBackgroundMcpUser(db, 'no-owner')).rejects.toThrow(
			new Error('Background MCP user was not found: no-owner'),
		)
	} finally {
		await env.APP_DB.prepare('ALTER TABLE orgs_hidden RENAME TO orgs').run()
	}
})

async function seedTeam() {
	const id = crypto.randomUUID()
	const now = new Date().toISOString()
	await env.APP_DB.prepare(
		`INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)`,
	)
		.bind(id, `team-${id}`, now, now)
		.run()
	return id
}

test('resolveBackgroundMcpUser finds a team, or no owner, in one D1 round trip', async () => {
	await ensureOwnerSchemas()
	const teamId = await seedTeam()
	const counting = createCountingD1(env.APP_DB)

	const team = await resolveBackgroundMcpUser(counting.db, teamId)
	expect(team.username).toBe(`team-${teamId}`)
	expect(counting.roundTrips).toBe(1)
	await resolveBackgroundMcpUser(counting.db, teamId)
	expect(counting.roundTrips).toBe(1)

	counting.reset()
	await expect(
		resolveBackgroundMcpUser(counting.db, 'no-owner'),
	).rejects.toThrow('Background MCP user was not found: no-owner')
	expect(counting.roundTrips).toBe(1)
})

test('resolveBackgroundMcpUser reads the rows singly after a transient batch failure only', async () => {
	await ensureOwnerSchemas()
	const teamId = await seedTeam()
	const failingBatch = (message: string) => {
		const { db } = createCountingD1(env.APP_DB)
		db.batch = async () => {
			throw new Error(message)
		}
		return db
	}
	await expect(
		resolveBackgroundMcpUser(
			failingBatch('D1_ERROR: Network connection lost.'),
			teamId,
		),
	).resolves.toMatchObject({ userId: teamId })
	await expect(
		resolveBackgroundMcpUser(failingBatch('D1_ERROR: malformed'), teamId),
	).rejects.toThrow(new Error('D1_ERROR: malformed'))
})
