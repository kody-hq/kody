import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import type * as orgsRepo from '#worker/orgs/repo.ts'
import type * as packageRepo from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { recordPackageAppAuthorityRejection } from '#worker/package-runtime/package-app-authority-rejections.ts'
import { denyPackageAppProfileReview } from '#worker/package-runtime/package-app-profile.ts'
import { buildWaitingItems } from '#universal/waiting.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { collectWaitingSignals } from './derive-waiting.ts'

const mocks = vi.hoisted(() => ({
	role: 'owner' as 'owner' | 'member',
	packages: [] as Array<SavedPackageRecord>,
}))

vi.mock('#worker/orgs/repo.ts', async (importOriginal) => ({
	...(await importOriginal<typeof orgsRepo>()),
	loadOrgBindingForOrg: async () => ({
		org: { id: 'org-a', slug: 'acme' },
		role: mocks.role,
	}),
}))

vi.mock('#worker/package-registry/repo.ts', async (importOriginal) => ({
	...(await importOriginal<typeof packageRepo>()),
	listSavedPackagesByUserId: async () => mocks.packages,
}))

const orgId = ownerIdFromStored('org-a')
const user = {
	userId: 11,
	stableUserId: orgId,
	personId: personIdFromStored('user-aaa'),
	email: 'owner@example.com',
	username: 'acme',
	emailVerified: true,
}

test('owners see a denied app call until its profile grants are set again', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../../migrations/', import.meta.url))
	const env = {
		APP_DB: createD1FromSqlite(sqlite),
		...createInMemoryUserMeterEnv().env,
	} as Env
	mocks.packages = [
		{ id: 'pkg-app', name: '@acme/app', kodyId: 'app', hasApp: true },
	] as Array<SavedPackageRecord>
	sqlite
		.prepare(
			`INSERT INTO package_app_authority (package_id, owner_id, updated_at)
			 VALUES ('pkg-app', ?, '2026-11-01T00:00:00.000Z')`,
		)
		.run(String(orgId))
	const now = new Date()
	const seenAt = new Date(now.getTime() - 60_000).toISOString()
	for (const kind of ['profile_denied', 'capability_not_declared'] as const) {
		await recordPackageAppAuthorityRejection({
			db: env.APP_DB,
			event: {
				ownerId: String(orgId),
				packageId: 'pkg-app',
				callName: kind === 'profile_denied' ? 'secretList' : 'jobList',
				kind,
				visitorId: null,
			},
			firstSeenAt: seenAt,
		})
	}

	const denied = async () =>
		(await collectWaitingSignals({ env, user, now })).appCallsDenied
	expect(await denied()).toEqual([
		{ id: 'pkg-app', name: '@acme/app', kodyId: 'app', callName: 'secretList' },
	])

	// Newer denials of removed apps never crowd out a live app's.
	for (let index = 0; index < 20; index++) {
		await recordPackageAppAuthorityRejection({
			db: env.APP_DB,
			event: {
				ownerId: String(orgId),
				packageId: `pkg-removed-${index}`,
				callName: 'secretList',
				kind: 'profile_denied',
				visitorId: null,
			},
			firstSeenAt: new Date(now.getTime() - 1_000).toISOString(),
		})
	}
	expect(await denied()).toEqual([
		{ id: 'pkg-app', name: '@acme/app', kodyId: 'app', callName: 'secretList' },
	])

	mocks.role = 'member'
	expect(await denied()).toEqual([])
	mocks.role = 'owner'

	sqlite
		.prepare(
			`UPDATE package_app_authority SET profile_grants_applied_at = ?
			 WHERE package_id = 'pkg-app'`,
		)
		.run(now.toISOString())
	expect(await denied()).toEqual([])
})

test("owners see a private app's pending access until it is approved or denied", async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../../migrations/', import.meta.url))
	const env = {
		APP_DB: createD1FromSqlite(sqlite),
		...createInMemoryUserMeterEnv().env,
	} as Env
	mocks.role = 'owner'
	mocks.packages = [
		{
			id: 'pkg-app',
			name: '@acme/app',
			kodyId: 'app',
			hasApp: true,
			isInternetVisible: false,
		},
	] as Array<SavedPackageRecord>
	sqlite
		.prepare(
			`INSERT INTO package_app_authority (
				package_id, owner_id, updated_at, profile_grants_commit,
				profile_grants_json, profile_grants_review
			) VALUES ('pkg-app', ?, '2026-11-01T00:00:00.000Z', 'commit-1', '[]', 'pending')`,
		)
		.run(String(orgId))
	const now = new Date()
	const pending = async () =>
		(await collectWaitingSignals({ env, user, now })).appAccessApprovals
	expect(await pending()).toEqual([
		{ id: 'pkg-app', name: '@acme/app', kodyId: 'app' },
	])
	expect(
		buildWaitingItems(
			await collectWaitingSignals({ env, user, now }),
			'acme',
		).filter((item) => item.kind === 'app-access-approval'),
	).toEqual([
		expect.objectContaining({
			kind: 'app-access-approval',
			title: '@acme/app waits for you to approve its access',
			why: 'The latest version asks for new app access that requires approval. Until then, its calls that need that access fail.',
			severity: 'block',
		}),
	])

	const folderReason =
		'Requests read access to Kody Files folder "Projects / Reports" (c8ca5a9d-2409-414c-a708-773864db6a68), including files added later and descendants that inherit access. An org owner must approve it.'
	sqlite
		.prepare(
			`UPDATE package_app_authority SET profile_grants_review_reasons_json = ?
			 WHERE package_id = 'pkg-app'`,
		)
		.run(
			JSON.stringify([
				'The scan could not follow a computed import.',
				folderReason,
			]),
		)
	expect(await pending()).toEqual([
		{
			id: 'pkg-app',
			name: '@acme/app',
			kodyId: 'app',
			folderReasons: [folderReason],
		},
	])
	expect(
		buildWaitingItems(await collectWaitingSignals({ env, user, now }), 'acme'),
	).toContainEqual(
		expect.objectContaining({
			kind: 'app-access-approval',
			why: `${folderReason} Until then, its calls that need that access fail.`,
		}),
	)

	// Members cannot approve, so nothing waits for them.
	mocks.role = 'member'
	expect(await pending()).toEqual([])
	mocks.role = 'owner'

	await denyPackageAppProfileReview({
		db: env.APP_DB,
		orgId: String(orgId),
		packageId: 'pkg-app',
		commit: 'commit-1',
	})
	expect(await pending()).toEqual([])
})

test('Waiting reads the same number of times for one app as for hundreds, and lists each app nobody runs as', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../../migrations/', import.meta.url))
	const queries: Array<string> = []
	const db = createD1FromSqlite(sqlite, { queries, maxBindings: 100 })
	mocks.role = 'owner'
	async function withApps(count: number, appDb = db) {
		mocks.packages = Array.from({ length: count }, (_, index) => ({
			id: `pkg-${index}`,
			name: `@acme/app-${index}`,
			kodyId: `app-${index}`,
			hasApp: true,
			isInternetVisible: false,
		})) as Array<SavedPackageRecord>
		queries.length = 0
		const signals = await collectWaitingSignals({
			env: { APP_DB: appDb, ...createInMemoryUserMeterEnv().env } as Env,
			user,
		})
		return { signals, reads: queries.length }
	}
	const one = await withApps(1)
	const many = await withApps(300)
	expect(one.signals.appsWithoutRunsAs).toHaveLength(1)
	expect(many.signals.appsWithoutRunsAs?.map((app) => app.id)).toEqual(
		mocks.packages.map((pkg) => pkg.id),
	)
	expect(many.reads).toBe(one.reads)

	// A failed read drops these items, never the rest of Waiting.
	await recordPackageAppAuthorityRejection({
		db,
		event: {
			ownerId: String(orgId),
			packageId: 'pkg-0',
			callName: 'secretList',
			kind: 'profile_denied',
			visitorId: null,
		},
		firstSeenAt: new Date().toISOString(),
	})
	consoleWarn.mockImplementation(() => {})
	const failed = await withApps(2, {
		...db,
		prepare(sql: string) {
			if (sql.includes('a.published_by_person_id')) {
				throw new Error('D1 is overloaded')
			}
			return db.prepare(sql)
		},
	} as D1Database)
	expect(failed.signals.appsWithoutRunsAs).toEqual([])
	expect(failed.signals.appCallsDenied).toHaveLength(1)
	expect(consoleWarn).toHaveBeenCalledWith(
		expect.stringContaining('could not read who apps run as'),
		expect.any(Error),
	)
})
