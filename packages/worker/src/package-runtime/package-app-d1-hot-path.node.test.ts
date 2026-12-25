import { DatabaseSync } from 'node:sqlite'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { readPackageAppAdmission } from '#app/package-app-admission.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	forgetPackageAppRunsAs,
	readPackageAppRunsAs,
	readPackageAppsRunsAs,
	recordPackageAppPublisher,
} from './package-app-authority.ts'
import { readTransferArtifactPublication } from './transfer-artifact-publications.ts'
import { prefetchPackageAppBuild } from './package-app.ts'
import { PackageAppRuntimeBridge } from './package-app-bridge.ts'
import {
	createPackageAppRequestVisit,
	packageAppAnonymousVisitTicketPrefix,
} from './package-app-visit-ticket.ts'

vi.mock(
	'#worker/test-support/apply-all-migrations.ts',
	async (importOriginal) =>
		(
			await import('#worker/credentials/cached-migrations.test-support.ts')
		).withCachedMigrations(await importOriginal()),
)

const now = '2026-12-20T05:00:00.000Z'
const endedRequestError = new Error(
	'This promise was created by a request that has since ended, so it can never settle.',
)

function createMigratedDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

function wrapCountingDb(db: D1Database, onPrepare?: (sql: string) => void) {
	const queries: Array<string> = []
	const counted = {
		...db,
		prepare(sql: string) {
			queries.push(sql)
			onPrepare?.(sql)
			return db.prepare(sql)
		},
		batch: db.batch.bind(db),
		exec: db.exec.bind(db),
	} as D1Database
	return { db: counted, queries }
}

test('readPackageAppAdmission uses package_capability_approvals index and coalesces concurrent bursts', async () => {
	const { sqlite, db } = createMigratedDb()
	const orgId = ownerIdFromStored('org-demo-1')
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			 VALUES (?, 'demo-org', 'pro', ?, ?)`,
		)
		.run(orgId, now, now)
	sqlite
		.prepare(
			`INSERT INTO handles (handle, org_id, created_at)
			 VALUES ('demo-org', ?, ?)`,
		)
		.run(orgId, now)
	sqlite
		.prepare(
			`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, serving_commit, manifest_path, source_root, created_at, updated_at)
			 VALUES ('src-1', ?, 'package', 'pkg-1', 'repo-1', 'commit-1', 'commit-1', 'package.json', '/', ?, ?)`,
		)
		.run(orgId, now, now)
	sqlite
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, tags_json, search_text, source_id, has_app, is_internet_visible, created_at, updated_at)
			 VALUES ('pkg-1', ?, '@demo-org/demo-app', 'demo-app', 'Demo', '[]', '', 'src-1', 1, 1, ?, ?)`,
		)
		.run(orgId, now, now)
	sqlite
		.prepare(
			`INSERT INTO package_capability_approvals (id, package_id, owner_user_id, published_commit, fingerprint, capability_set_json, approved_by_user_id, approved_at, created_at)
			 VALUES ('apr-1', 'pkg-1', ?, 'commit-1', 'fp-1', '{}', 'user-1', ?, ?)`,
		)
		.run(orgId, now, now)

	let capturedSql = ''
	const { db: countedDb, queries } = wrapCountingDb(db, (sql) => {
		if (sql.includes('WITH owner AS MATERIALIZED')) capturedSql = sql
	})

	const results = await Promise.all(
		Array.from({ length: 10 }, () =>
			readPackageAppAdmission({
				db: countedDb,
				handle: 'demo-org',
				slug: 'demo-app',
			}),
		),
	)
	expect(queries).toHaveLength(1)
	for (const result of results) {
		expect(result?.approvedCommit).toBe('commit-1')
	}

	const planRows = sqlite
		.prepare(`EXPLAIN QUERY PLAN ${capturedSql}`)
		.all('demo-org', 'demo-app', null) as Array<{ detail: string }>
	const details = planRows.map((row) => row.detail)
	expect(
		details.some((detail) =>
			detail.includes('package_capability_approvals_package_id_idx'),
		),
	).toBe(true)
	expect(
		details.some((detail) =>
			detail.includes('AUTOMATIC COVERING INDEX (owner_user_id=?)'),
		),
	).toBe(false)
	expect(
		details.filter((detail) => detail.includes('idx_saved_packages_user_name')),
	).toHaveLength(1)

	// Sequential call after settlement still reads live D1 so revocation is immediate.
	sqlite
		.prepare('DELETE FROM package_capability_approvals WHERE package_id = ?')
		.run('pkg-1')
	const afterRevoke = await readPackageAppAdmission({
		db: countedDb,
		handle: 'demo-org',
		slug: 'demo-app',
	})
	expect(afterRevoke?.approvedCommit).toBeNull()
	expect(queries).toHaveLength(2)
})

test('readPackageAppRunsAs resolves publisher, membership, and root profile in one D1 query and fails closed on revocation', async () => {
	const { sqlite, db } = createMigratedDb()
	const stableUserId = 'user-publisher-1'
	sqlite
		.prepare(
			`INSERT INTO users (id, username, email, stable_user_id, password_hash, email_verified_at)
			 VALUES (1, 'publisher', 'publisher@example.com', ?, 'unused', ?)`,
		)
		.run(stableUserId, now)
	await provisionPersonalOrg(db, { stableUserId, username: 'publisher' })
	const orgId = ownerIdFromStored('org-demo-2')
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			 VALUES (?, 'team-demo', 'pro', ?, ?)`,
		)
		.run(orgId, now, now)
	sqlite
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'owner', ?)`,
		)
		.run(orgId, stableUserId, now)
	const scope = { orgId, packageId: 'pkg-runs-as-1' }
	await recordPackageAppPublisher({ db, scope, personId: stableUserId })
	const profileId = 'prf_demo_app_1'
	sqlite
		.prepare(
			`INSERT INTO profiles (id, org_id, owner_kind, acting_user_id, parent_profile_id, name, depth, created_by_user_id, created_at, updated_at, package_app_id)
			 VALUES (?, ?, 'person', ?, NULL, 'demo-app-profile', 1, ?, ?, ?, ?)`,
		)
		.run(
			profileId,
			orgId,
			stableUserId,
			stableUserId,
			now,
			now,
			scope.packageId,
		)
	sqlite
		.prepare(
			`UPDATE package_app_authority SET profile_id = ? WHERE package_id = ? AND owner_id = ?`,
		)
		.run(profileId, scope.packageId, orgId)
	forgetPackageAppRunsAs(scope)

	const { db: countedDb, queries } = wrapCountingDb(db)
	const ready = await readPackageAppRunsAs(countedDb, scope)
	expect(queries).toHaveLength(1)
	expect(ready).toMatchObject({
		status: 'ready',
		personId: stableUserId,
		role: 'owner',
		request: {
			credential: {
				profileId,
				profileChain: [profileId],
			},
		},
	})

	// Revoking the profile fails closed immediately on next read.
	sqlite
		.prepare(`UPDATE profiles SET revoked_at = ? WHERE id = ?`)
		.run(now, profileId)
	const revoked = await readPackageAppRunsAs(countedDb, scope)
	expect(revoked).toMatchObject({
		status: 'unavailable',
		reason: 'profile-unavailable',
	})

	// Removing org membership fails closed immediately on next read.
	sqlite
		.prepare(`UPDATE profiles SET revoked_at = NULL WHERE id = ?`)
		.run(profileId)
	sqlite
		.prepare(
			`UPDATE org_memberships SET deleted_at = ? WHERE org_id = ? AND user_id = ?`,
		)
		.run(now, orgId, stableUserId)
	const removedMember = await readPackageAppRunsAs(countedDb, scope)
	expect(removedMember).toMatchObject({
		status: 'unavailable',
		reason: 'person-unavailable',
	})
})

test('a bulk runs-as read answers every app exactly as its single read does, and one failure stays with its app', async () => {
	const { sqlite } = createMigratedDb()
	const db = createD1FromSqlite(sqlite, { maxBindings: 100 })
	const orgId = ownerIdFromStored('org-bulk')
	const otherOrgId = ownerIdFromStored('org-bulk-other')
	for (const [id, slug] of [
		[orgId, 'bulk'],
		[otherOrgId, 'bulk-other'],
	] as const) {
		sqlite
			.prepare(
				`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
				 VALUES (?, ?, 'pro', ?, ?)`,
			)
			.run(id, slug, now, now)
	}
	const people = [
		'owner',
		'member',
		'suspended',
		'deleting',
		'deleted',
		'removed',
		'outsider',
	]
	for (const [index, username] of people.entries()) {
		sqlite
			.prepare(
				`INSERT INTO users (id, username, email, stable_user_id, password_hash, email_verified_at)
				 VALUES (?, ?, ?, ?, 'unused', ?)`,
			)
			.run(index + 1, username, `${username}@example.com`, username, now)
		await provisionPersonalOrg(db, { stableUserId: username, username })
		if (username === 'outsider') continue
		sqlite
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at)
				 VALUES (?, ?, ?, ?)`,
			)
			.run(orgId, username, username === 'owner' ? 'owner' : 'member', now)
	}
	sqlite.exec(`
		UPDATE users SET suspended_at = '${now}' WHERE stable_user_id = 'suspended';
		UPDATE users SET deleting_at = '${now}' WHERE stable_user_id = 'deleting';
		UPDATE users SET deleted_at = '${now}' WHERE stable_user_id = 'deleted';
		UPDATE org_memberships SET deleted_at = '${now}'
			WHERE org_id = 'org-bulk' AND user_id = 'removed';
	`)
	function addProfile(
		id: string,
		input: {
			org?: string
			person?: string
			parent?: string
			app?: string
			revokedAt?: string
			expiresAt?: string
		} = {},
	) {
		sqlite
			.prepare(
				`INSERT INTO profiles (id, org_id, acting_user_id, parent_profile_id, name, depth, created_by_user_id, created_at, updated_at, package_app_id, revoked_at, expires_at)
				 VALUES (?, ?, ?, ?, ?, ?, 'owner', ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				input.org ?? orgId,
				input.person ?? 'owner',
				input.parent ?? null,
				id,
				input.parent ? 2 : 1,
				now,
				now,
				input.app ?? null,
				input.revokedAt ?? null,
				input.expiresAt ?? null,
			)
	}
	addProfile('parent')
	addProfile('foreign-parent', { org: otherOrgId })
	const notSet = 'not-set'
	const noPerson = 'person-unavailable'
	const noProfile = 'profile-unavailable'
	const cases: Array<{
		app: string
		publisher?: string | null
		owner?: string
		profile?: Parameters<typeof addProfile>[1]
		expected: string
	}> = [
		{ app: 'owner', publisher: 'owner', profile: {}, expected: 'ready' },
		{
			app: 'member',
			publisher: 'member',
			profile: { person: 'member' },
			expected: 'ready',
		},
		{ app: 'unknown', publisher: null, profile: {}, expected: notSet },
		{ app: 'blank', publisher: ' ', profile: {}, expected: notSet },
		{
			app: 'other-org-app',
			owner: otherOrgId,
			publisher: 'owner',
			profile: {},
			expected: notSet,
		},
		...['suspended', 'deleting', 'deleted', 'removed', 'outsider'].map(
			(person) => ({
				app: person,
				publisher: person,
				profile: { person },
				expected: noPerson,
			}),
		),
		{ app: 'missing-person', publisher: 'nobody', expected: noPerson },
		{ app: 'no-profile', publisher: 'owner', expected: noProfile },
		{
			app: 'revoked',
			publisher: 'owner',
			profile: { revokedAt: now },
			expected: noProfile,
		},
		{
			app: 'expired',
			publisher: 'owner',
			profile: { expiresAt: '2020-01-01T00:00:00.000Z' },
			expected: noProfile,
		},
		{
			app: 'other-publisher',
			publisher: 'owner',
			profile: { person: 'member' },
			expected: noProfile,
		},
		{
			app: 'other-app',
			publisher: 'owner',
			profile: { app: 'pkg-someone-else' },
			expected: noProfile,
		},
		{
			app: 'other-org-profile',
			publisher: 'owner',
			profile: { org: otherOrgId },
			expected: noProfile,
		},
		{
			app: 'nested',
			publisher: 'owner',
			profile: { parent: 'parent' },
			expected: noProfile,
		},
		{
			app: 'nested-foreign-parent',
			publisher: 'owner',
			profile: { parent: 'foreign-parent' },
			expected: 'ready',
		},
	]
	for (const { app, publisher, owner, profile } of cases) {
		const packageId = `pkg-${app}`
		if (profile) addProfile(`prf-${app}`, { app: packageId, ...profile })
		sqlite
			.prepare(
				`INSERT INTO package_app_authority (package_id, owner_id, published_by_person_id, profile_id, updated_at)
				 VALUES (?, ?, ?, ?, ?)`,
			)
			.run(
				packageId,
				owner ?? orgId,
				publisher ?? null,
				profile ? `prf-${app}` : null,
				now,
			)
	}
	const never = Array.from({ length: 150 }, (_, index) => `pkg-never-${index}`)
	const packageIds = [...cases.map(({ app }) => `pkg-${app}`), ...never]

	async function expectBulkMatchesSingle() {
		const bulk = await readPackageAppsRunsAs(db, { orgId, packageIds })
		const single = new Map(
			await Promise.all(
				packageIds.map(
					async (packageId) =>
						[
							packageId,
							{
								status: 'fulfilled',
								value: await readPackageAppRunsAs(db, { orgId, packageId }),
							},
						] as const,
				),
			),
		)
		expect(bulk).toEqual(single)
		return new Map(
			[...bulk].map(([packageId, read]) => {
				if (read.status === 'rejected') throw read.reason
				return [
					packageId,
					read.value.status === 'ready' ? 'ready' : read.value.reason,
				]
			}),
		)
	}
	expect(await expectBulkMatchesSingle()).toEqual(
		new Map([
			...cases.map(({ app, expected }) => [`pkg-${app}`, expected] as const),
			...never.map((packageId) => [packageId, notSet] as const),
		]),
	)

	// The bulk read of nested profiles fails: only the apps that need it do.
	const failingChains = {
		...db,
		prepare(sql: string) {
			if (sql.includes('RECURSIVE')) throw new Error('D1 is overloaded')
			return db.prepare(sql)
		},
	} as D1Database
	const partial = await readPackageAppsRunsAs(failingChains, {
		orgId,
		packageIds,
	})
	expect(
		[...partial].flatMap(([packageId, read]) =>
			read.status === 'rejected' ? [packageId] : [],
		),
	).toEqual(['pkg-nested', 'pkg-nested-foreign-parent'])

	sqlite
		.prepare('UPDATE orgs SET suspended_at = ? WHERE id = ?')
		.run(now, orgId)
	expect((await expectBulkMatchesSingle()).get('pkg-owner')).toBe(noPerson)
})

test('readTransferArtifactPublication coalesces concurrent bursts and observes committed transfers immediately', async () => {
	let currentRow: { transfer_id: string } | null = null
	const queries: Array<string> = []
	const mockDb = {
		prepare(sql: string) {
			queries.push(sql)
			return {
				bind() {
					return {
						async first() {
							await Promise.resolve()
							return currentRow
						},
					}
				},
			}
		},
	} as unknown as D1Database
	const identity = { sourceId: 'src-transfer-1', publishedCommit: 'commit-t1' }

	const burst = await Promise.all(
		Array.from({ length: 10 }, () =>
			readTransferArtifactPublication(mockDb, identity),
		),
	)
	expect(burst).toEqual(Array(10).fill(undefined))
	expect(queries).toHaveLength(1)

	// Immediately observes a newly committed transfer after the burst settles.
	currentRow = { transfer_id: 'tr-1' }
	expect(await readTransferArtifactPublication(mockDb, identity)).toBe('tr-1')
	expect(queries).toHaveLength(2)
})

test('cold app prefetches coalesce D1 reads but recover when the first request ends', async () => {
	const { db } = createMigratedDb()
	const { db: countedDb, queries } = wrapCountingDb(db)
	const endedRead = Promise.withResolvers<never>()
	const prepare = countedDb.prepare
	let profileReads = 0
	countedDb.prepare = (sql) => {
		const statement = prepare(sql)
		if (
			sql.includes('SELECT profile_grants_commit, profile_grants_json') &&
			++profileReads === 1
		) {
			const bind = statement.bind.bind(statement)
			statement.bind = (...params) =>
				Object.assign(bind(...params), { first: () => endedRead.promise })
		}
		return statement
	}
	const env = {
		APP_DB: countedDb,
		LOADER: {},
	} as unknown as Env
	const manifest = parseAuthoredPackageJson({
		content: JSON.stringify({
			name: '@demo-org/demo-app',
			kody: {
				description: 'Demo',
				app: { entry: './app.ts' },
			},
		}),
	})
	const source = {
		id: 'src-build-1',
		user_id: ownerIdFromStored('org-build-1'),
		entity_kind: 'package' as const,
		entity_id: 'pkg-build-1',
		repo_id: 'repo-build-1',
		published_commit: 'commit-build-1',
		publish_attempt_seq: 1,
		published_attempt: 1,
		serving_commit: 'commit-build-1',
		held_commit: null,
		indexed_commit: 'commit-build-1',
		manifest_path: 'package.json',
		source_root: '/',
		last_external_check_at: null,
		external_check_until: null,
		created_at: now,
		updated_at: now,
	}

	const input = {
		env,
		baseUrl: 'https://kody.codes',
		userId: ownerIdFromStored('org-build-1'),
		savedPackage: {
			id: 'pkg-build-1',
			kodyId: 'demo-app',
			name: '@demo-org/demo-app',
			sourceId: 'src-build-1',
		},
		publishedCommit: 'commit-build-1',
		manifest: Promise.resolve({ manifest, source }),
		runtime: {
			servingUsername: 'demo-org',
			hostedOrigin: 'https://demo-app--demo-org.kody.run',
			mount: 'user-subdomain' as const,
		},
	}

	const first = prefetchPackageAppBuild(input)
	const others = Array.from({ length: 9 }, () => prefetchPackageAppBuild(input))
	expect(first).toBeDefined()
	for (const other of others) {
		expect(other).toBeDefined()
		expect(other).not.toBe(first)
	}
	expect(profileReads).toBe(1)
	endedRead.reject(endedRequestError)
	await expect(first?.reads.readOnlyStorageIds).rejects.toThrow(
		endedRequestError,
	)
	await expect(
		Promise.all(others.map((other) => other?.reads.readOnlyStorageIds)),
	).resolves.toEqual(Array.from({ length: 9 }, () => []))
	expect(profileReads).toBe(2)
	await Promise.all([
		first?.reads.capabilityAllowance,
		...others.map((other) => other?.reads.capabilityAllowance),
	])
	expect(
		queries.filter((sql) =>
			sql.includes('FROM package_app_capability_allowances'),
		),
	).toHaveLength(1)
})

test('front admission retries when a coalesced request ends', async () => {
	const endedRead = Promise.withResolvers<never>()
	const first = vi
		.fn()
		.mockReturnValueOnce(endedRead.promise)
		.mockResolvedValueOnce(null)
	const db = {
		prepare: () => ({ bind: () => ({ first }) }),
	} as unknown as D1Database
	const input = {
		db,
		handle: 'demo-org',
		slug: 'demo-app',
		preferAdmissionRecord: true,
	}

	const original = readPackageAppAdmission(input)
	const waiting = readPackageAppAdmission(input)
	expect(first).toHaveBeenCalledTimes(1)
	endedRead.reject(endedRequestError)
	await expect(original).rejects.toThrow(endedRequestError)
	await expect(waiting).resolves.toBeNull()
	expect(first).toHaveBeenCalledTimes(2)
})

test('front admission propagates a shared D1 failure without starting more queries', async () => {
	const pending = Promise.withResolvers<never>()
	const error = new Error('D1_ERROR: no such table: handles')
	const first = vi
		.fn()
		.mockReturnValueOnce(pending.promise)
		.mockRejectedValue(error)
	const db = {
		prepare: () => ({ bind: () => ({ first }) }),
	} as unknown as D1Database
	const input = {
		db,
		handle: 'demo-org',
		slug: 'demo-app',
		preferAdmissionRecord: true,
	}

	const reads = Promise.allSettled(
		Array.from({ length: 10 }, () => readPackageAppAdmission(input)),
	)
	pending.reject(error)
	expect(await reads).toEqual(
		Array.from({ length: 10 }, () => ({ status: 'rejected', reason: error })),
	)
	expect(first).toHaveBeenCalledTimes(1)

	first.mockResolvedValueOnce(null)
	await expect(readPackageAppAdmission(input)).resolves.toBeNull()
	expect(first).toHaveBeenCalledTimes(2)
})

test('storageGet with a lazy anonymous visit ticket skips package_app_visits D1 primary verification', async () => {
	const { db } = createMigratedDb()
	const { db: countedDb, queries } = wrapCountingDb(db)
	const secretEnv = {
		APP_DB: countedDb,
		SECRET_STORE_KEY: '0123456789abcdef0123456789abcdef',
	}
	const audience = {
		host: 'demo-app--demo-org.kody.run',
		packageId: 'pkg-storage-1',
		kodyId: 'demo-app',
		sourceId: 'src-storage-1',
		publishedCommit: 'commit-1',
	}
	const visit = await createPackageAppRequestVisit({
		env: secretEnv,
		visitor: null,
		owner: {
			userId: ownerIdFromStored('org-storage-1'),
			orgSlug: 'demo-org',
			email: '',
			displayName: 'Demo',
		},
		audience,
		request: null,
		requireAnonymousTicket: true,
		deferAnonymousTicket: true,
	})
	expect(visit.ticket?.startsWith(packageAppAnonymousVisitTicketPrefix)).toBe(
		true,
	)

	const storageGetMock = vi.fn(async () => ({ value: 'cover-bytes' }))
	const bridge = new PackageAppRuntimeBridge(
		{
			waitUntil: () => {},
			props: {
				userId: ownerIdFromStored('org-storage-1'),
				packageId: 'pkg-storage-1',
				kodyId: 'demo-app',
				sourceId: 'src-storage-1',
				publishedCommit: 'commit-1',
				baseUrl: 'https://kody.codes',
				visitAudience: audience,
				packageBindingToken: 'binding-token',
				capabilityAllowance: [],
				readOnlyPackageStorageIds: [],
			},
		} as unknown as ConstructorParameters<typeof PackageAppRuntimeBridge>[0],
		{
			...secretEnv,
			STORAGE_RUNNER: {
				idFromName: () => 'storage-do-id',
				get: () => ({ getValue: storageGetMock }),
			},
		} as unknown as Env,
	)

	const result = await bridge.storageGet({
		storageId: 'pkg-storage-1:facet:covers',
		key: 'cover-1',
		visitTicket: visit.ticket,
	})
	expect(result).toEqual({ value: 'cover-bytes' })
	expect(
		queries.filter((sql) => sql.includes('package_app_visits')),
	).toHaveLength(0)
})
