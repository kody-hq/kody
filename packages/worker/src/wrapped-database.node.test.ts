import { DatabaseSync } from 'node:sqlite'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { afterEach, expect, test, vi } from 'vitest'
import {
	callerFeatureFlagEvaluationTtlMs,
	resolveCallerFeatureFlags,
} from '#mcp/capabilities/access-control.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { AccountSuspendedError } from '#worker/account/account-suspension.ts'
import { installD1ReplicaReads } from '#worker/d1-replica-reads.ts'
import {
	getCachedUserPlan,
	invalidateCachedUserEntitlement,
} from '#worker/entitlements/service.ts'
import { resolveBackgroundMcpUser } from '#worker/identity/background-mcp-user.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { withPackageAppAdmissionWrites } from '#worker/package-runtime/package-app-admission-writes.ts'
import { promiseLruCacheInFlightWaitMs } from '#worker/package-registry/published-package-cache.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

afterEach(() => {
	vi.useRealTimers()
})

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../migrations/', import.meta.url))
	const bindings = {
		APP_DB: createD1FromSqlite(sqlite),
		BUNDLE_ARTIFACTS_KV: { delete: async () => {} },
	} as unknown as Env
	async function account(id: number, username: string) {
		const email = `${username}@example.com`
		const userId = testStableUserIdFromEmail(email)
		sqlite
			.prepare(
				`INSERT INTO users (id, username, email, password_hash, stable_user_id, personal_org_id, email_verified_at)
				 VALUES (?, ?, ?, 'hash', ?, ?, '2026-01-01T00:00:00.000Z')`,
			)
			.run(id, username, email, userId, userId)
		await provisionPersonalOrg(bindings.APP_DB, {
			stableUserId: userId,
			username,
		})
		return {
			email,
			userId,
			setPlan(plan: string) {
				sqlite
					.prepare('UPDATE orgs SET plan = ? WHERE id = ?')
					.run(plan, userId)
			},
			setFlag(enabled: boolean) {
				sqlite
					.prepare(
						`INSERT INTO feature_flag_user_overrides (flag_key, user_id, enabled, updated_at)
						 VALUES ('demo-indicator', ?, ?, '2026-01-01')
						 ON CONFLICT DO UPDATE SET enabled = excluded.enabled`,
					)
					.run(id, enabled ? 1 : 0)
			},
		}
	}
	return {
		sqlite,
		bindings,
		/** What each queue batch and package app call builds for itself. */
		request() {
			const env = withPackageAppAdmissionWrites(bindings, () => {})
			expect(env.APP_DB).not.toBe(bindings.APP_DB)
			return env
		},
		ada: await account(1, 'ada'),
		bob: await account(2, 'bob'),
	}
}

type Account = Awaited<ReturnType<typeof setup>>['ada']

async function readFlag(env: Env, { email, userId }: Account) {
	const flags = await resolveCallerFeatureFlags(
		env,
		createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://kody.test',
			user: {
				userId: personIdFromStored(userId),
				email,
				displayName: 'Fixture',
			},
		}),
	)
	return flags['demo-indicator']
}

test('requests share plan and flag entries per account, and only until they expire', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	const { ada, bob, request } = await setup()
	ada.setPlan('max')
	ada.setFlag(true)
	expect(await getCachedUserPlan(request().APP_DB, ada)).toBe('max')
	expect(await readFlag(request(), ada)).toBe(true)

	// Another account never gets the first account's entry.
	expect(await getCachedUserPlan(request().APP_DB, bob)).toBe('free')
	expect(await readFlag(request(), bob)).toBe(false)

	ada.setPlan('free')
	ada.setFlag(false)
	expect(await getCachedUserPlan(request().APP_DB, ada)).toBe('max')
	expect(await readFlag(request(), ada)).toBe(true)
	vi.advanceTimersByTime(callerFeatureFlagEvaluationTtlMs)
	expect(await readFlag(request(), ada)).toBe(false)
	expect(await getCachedUserPlan(request().APP_DB, ada)).toBe('max')
	vi.advanceTimersByTime(60_000 - callerFeatureFlagEvaluationTtlMs)
	expect(await getCachedUserPlan(request().APP_DB, ada)).toBe('free')
})

test('a plan write in one request drops the entry other requests read', async () => {
	const { ada, request } = await setup()
	expect(await getCachedUserPlan(request().APP_DB, ada)).toBe('free')
	ada.setPlan('max')
	invalidateCachedUserEntitlement(request().APP_DB, ada.userId)
	expect(await getCachedUserPlan(request().APP_DB, ada)).toBe('max')
})

test('a database that can read a replica keeps its own entries', async () => {
	const { ada, bindings, request } = await setup()
	const website = withPackageAppAdmissionWrites(bindings)
	installD1ReplicaReads(website)
	expect(await getCachedUserPlan(website.APP_DB, ada)).toBe('free')
	ada.setPlan('max')
	expect(await getCachedUserPlan(request().APP_DB, ada)).toBe('max')
	expect(await getCachedUserPlan(website.APP_DB, ada)).toBe('free')
})

test('a suspension stops the next request, because account state is not shared', async () => {
	const { ada, request, sqlite } = await setup()
	await resolveBackgroundMcpUser(request().APP_DB, ada.userId)
	sqlite
		.prepare(`UPDATE users SET suspended_at = '2026-01-02' WHERE id = 1`)
		.run()
	await expect(
		resolveBackgroundMcpUser(request().APP_DB, ada.userId),
	).rejects.toBeInstanceOf(AccountSuspendedError)
})

test('a request does not hang on the read of a request that ended', async () => {
	vi.useFakeTimers()
	const { ada, bindings, request } = await setup()
	const { APP_DB } = bindings
	const prepare = APP_DB.prepare.bind(APP_DB)
	const ended = request()
	vi.spyOn(APP_DB, 'prepare').mockImplementation((sql) => {
		const statement = prepare(sql)
		const pending = {
			bind: () => pending,
			first: () => new Promise(() => {}),
		} as unknown as D1PreparedStatement
		return /AS org_id, o\.plan/.test(sql) ? pending : statement
	})
	void getCachedUserPlan(ended.APP_DB, ada)
	await vi.advanceTimersByTimeAsync(0)
	vi.mocked(APP_DB.prepare).mockImplementation(prepare)

	const next = getCachedUserPlan(request().APP_DB, ada)
	await vi.advanceTimersByTimeAsync(promiseLruCacheInFlightWaitMs)
	expect(await next).toBe('free')
})
