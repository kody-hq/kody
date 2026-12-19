import { DatabaseSync } from 'node:sqlite'
import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { waitingSummaryCapability } from './waiting-summary.ts'

function createWaitingTestDb(input: {
	email: string
	emailVerified: boolean
	missingUser?: boolean
	dismissedOnboarding?: boolean
}) {
	const stableUserId = testStableUserIdFromEmail(input.email)
	return {
		stableUserId,
		db: {
			prepare(query: string) {
				const normalized = query.replace(/\s+/g, ' ').trim().toLowerCase()
				return {
					bind(...params: Array<unknown>) {
						return {
							async first<T>() {
								if (input.missingUser) return null
								if (
									normalized.includes('from users') &&
									normalized.includes('email_verified_at')
								) {
									return {
										id: 11,
										email_verified_at: input.emailVerified
											? '2026-01-01 00:00:00'
											: null,
									} as T
								}
								if (
									normalized.includes('from users') &&
									normalized.includes('onboarding_checklist_dismissed_at')
								) {
									return {
										first_search_at: '2026-01-02 00:00:00',
										first_execute_at: '2026-01-02 00:00:00',
										first_saved_package_at: '2026-01-02 00:00:00',
										onboarding_checklist_dismissed_at: input.dismissedOnboarding
											? '2026-01-02 00:00:00'
											: null,
									} as T
								}
								void params
								return null
							},
							async all() {
								return { results: [] }
							},
						}
					},
				}
			},
		} as unknown as D1Database,
	}
}

test('waitingSummary requires auth and stays self-scoped', async () => {
	const email = 'waiting-summary@example.com'
	const { stableUserId, db } = createWaitingTestDb({
		email,
		emailVerified: true,
		dismissedOnboarding: true,
	})
	const env = { APP_DB: db } as Env
	const callerContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://example.com/',
		user: {
			userId: personIdFromStored(stableUserId),
			email,
			displayName: 'Waiting',
			username: 'waiting',
		},
	})

	await expect(
		waitingSummaryCapability.handler(
			{},
			{
				env,
				callerContext: createMcpCallerContext({
					source: { kind: 'mcp-oauth' },
					baseUrl: 'https://example.com/',
				}),
			},
		),
	).rejects.toThrow(/Authenticated MCP user/)

	const dismissed = await waitingSummaryCapability.handler(
		{},
		{ env, callerContext },
	)
	expect(dismissed.waiting_url).toBe('https://example.com/@waiting/-/waiting')
	expect(dismissed.items.every((item) => item.kind === 'first-use')).toBe(true)
	expect(dismissed.items.map((item) => item.id)).toEqual([
		'first-use:memory',
		'first-use:job',
		'first-use:integration',
		'first-use:secret',
		'first-use:discord',
	])
	expect(dismissed.count).toBe(dismissed.items.length)

	const unverifiedDb = createWaitingTestDb({
		email,
		emailVerified: false,
		dismissedOnboarding: true,
	})
	const unverified = await waitingSummaryCapability.handler(
		{},
		{
			env: { APP_DB: unverifiedDb.db } as Env,
			callerContext,
		},
	)
	expect(unverified.items[0]).toMatchObject({
		id: 'verify-email',
		kind: 'verify-email',
		who: 'you',
		do_label: 'Verify email',
		href: 'https://example.com/pending-verification',
		severity: 'block',
	})
	expect(unverified.count).toBe(1 + dismissed.count)
	expect(
		unverified.items
			.filter((item) => item.kind === 'first-use')
			.map((item) => item.id),
	).toEqual(dismissed.items.map((item) => item.id))

	const missing = await waitingSummaryCapability.handler(
		{},
		{
			env: {
				APP_DB: createWaitingTestDb({
					email,
					emailVerified: true,
					missingUser: true,
				}).db,
			} as Env,
			callerContext,
		},
	)
	expect(missing).toEqual({
		count: 0,
		waiting_url: 'https://example.com/@waiting/-/waiting',
		items: [],
	})
})

test.each([
	{ slug: 'personal', path: '/account/usage#credits' },
	{ slug: 'example-team', path: '/@example-team/-/usage#credits' },
])(
	'waitingSummary links the $slug monthly cap to its credits',
	async ({ slug, path }) => {
		using sqlite = new DatabaseSync(':memory:')
		applyAllMigrations(
			sqlite,
			new URL('../../../../migrations/', import.meta.url),
		)
		const email = 'waiting-summary@example.com'
		const personId = personIdFromStored(testStableUserIdFromEmail(email))
		const personalOrgId = ownerIdFromStored('a'.repeat(64))
		const orgId =
			slug === 'personal' ? personalOrgId : ownerIdFromStored('b'.repeat(64))
		sqlite
			.prepare(
				`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id)
			 VALUES ('personal', ?, 'hash', ?, ?)`,
			)
			.run(email, personId, personalOrgId)
		sqlite
			.prepare(
				`INSERT INTO orgs (id, slug, plan, admin_credits_eligible, created_at, updated_at)
			 VALUES (?, ?, 'pro', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
			)
			.run(orgId, slug)
		sqlite
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'owner', CURRENT_TIMESTAMP)`,
			)
			.run(orgId, personId)
		sqlite
			.prepare(
				`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, has_app)
			 VALUES ('package', ?, 'Package', 'package', '', 'source', 1)`,
			)
			.run(orgId)
		sqlite
			.prepare(
				`INSERT INTO usage_rollups (user_id, metric, month, event_count)
			 VALUES (?, 'dynamic_worker_day', ?, 2001)`,
			)
			.run(orgId, utcMonthKey())
		const result = await waitingSummaryCapability.handler(
			{},
			{
				env: { APP_DB: createD1FromSqlite(sqlite) } as Env,
				callerContext: createMcpCallerContext({
					source: { kind: 'mcp-oauth' },
					baseUrl: 'https://example.com/',
					user: {
						userId: personId,
						personalOrgId,
						username: 'personal',
						displayName: 'Personal',
						email,
					},
					orgBinding: { org: { id: orgId, slug }, role: 'owner' },
				}),
			},
		)
		expect(result.items).toContainEqual(
			expect.objectContaining({
				id: 'entitlement:unique_worker_days',
				href: `https://example.com${path}`,
			}),
		)
	},
)
