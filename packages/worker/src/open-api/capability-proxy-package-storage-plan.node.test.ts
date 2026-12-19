import type { ApiInvocationContext } from '#worker/open-api/context.ts'
import { runCapabilityProxyCall } from '#worker/open-api/capability-proxy.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { signLocalExecutePackageBinding } from '#worker/package-runtime/local-execute-package-binding.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import type * as EntitlementsService from '#worker/entitlements/service.ts'
import { listUserStorageBucketUsage } from '#worker/storage-buckets/service.ts'
import type * as StorageBucketsService from '#worker/storage-buckets/service.ts'
import {
	formatServerTimingHeader,
	type ServerTimingEntry,
} from '#worker/server-timing.ts'
import { createCapabilityProxyPackageHostTools } from './capability-proxy-package-grants.ts'

// 22.9 MB already stored: over the Free 16 MiB limit, far under Pro.
const usedBytes = 22_900_000

vi.mock('#worker/entitlements/service.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof EntitlementsService>()
	return { ...actual, readStorageBytesFromUserMeter: async () => usedBytes }
})

vi.mock('#worker/storage-buckets/service.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof StorageBucketsService>()
	return {
		...actual,
		listUserStorageBucketEstimates: vi.fn(async () => []),
		listUserStorageBucketUsage: vi.fn<
			typeof StorageBucketsService.listUserStorageBucketUsage
		>(async () => []),
		registerStorageBucket: async () => undefined,
		recordStorageBucketEstimate: async () => undefined,
		maybeRefreshStorageBucketEstimate: async () => undefined,
	}
})

const migrationsDirectory = new URL('../../migrations/', import.meta.url)
const memberId = 'a'.repeat(64)
const memberEmail = 'member@example.com'
const teamOrgId = 'b'.repeat(64)
const packageId = 'lineage'

function createDb(teamPlan: 'free' | 'pro') {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrationsDirectory)
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			 VALUES (?, 'member', 'free', 'now', 'now'), (?, 'kody', ?, 'now', 'now')`,
		)
		.run(memberId, teamOrgId, teamPlan)
	sqlite
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id)
			 VALUES ('member', ?, 'hash', ?, ?)`,
		)
		.run(memberEmail, memberId, memberId)
	sqlite
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			 VALUES (?, ?, ?, ?, 'Org package', 'source-lineage')`,
		)
		.run(packageId, teamOrgId, packageId, packageId)
	sqlite
		.prepare(
			`INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type,
			   subject_id, preset, created_by_user_id, created_at, updated_at)
			 VALUES ('grant-lineage', ?, 'package', ?, 'user', ?, 'use', ?, 'now', 'now')`,
		)
		.run(teamOrgId, packageId, memberId, memberId)
	sqlite
		.prepare(
			`INSERT INTO grant_permissions (grant_id, permission)
			 VALUES ('grant-lineage', 'package:read'), ('grant-lineage', 'package:execute')`,
		)
		.run()
	sqlite
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', 'now')`,
		)
		.run(teamOrgId, memberId)
	return createD1FromSqlite(sqlite)
}

function createEnv(db: D1Database) {
	const writeLimits: Array<number> = []
	const runner = {
		sqlBatchWithinLimit: async () => ({
			withinLimit: true,
			result: [{ rows: [{ value: 1 }] }],
			databaseBytes: 0,
		}),
		getEstimatedBytes: async () => ({ estimatedBytes: 0 }),
		setValueWithinLimit: async (payload: { maxDatabaseBytes: number }) => {
			writeLimits.push(payload.maxDatabaseBytes)
			return payload.maxDatabaseBytes >= 64
				? { withinLimit: true, result: { ok: true }, databaseBytes: 64 }
				: { withinLimit: false, databaseBytes: 64, previousDatabaseBytes: 0 }
		},
	}
	const env = {
		APP_DB: db,
		SECRET_STORE_KEY: 'test-secret-store-key',
		STORAGE_RUNNER: {
			idFromName: (name: string) => name,
			get: () => runner,
		},
	} as unknown as Env
	return { env, writeLimits }
}

function memberInTeamOrg() {
	return createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://kody.codes',
		executionOrigin: 'interactive',
		user: {
			userId: personIdFromStored(memberId),
			email: memberEmail,
			displayName: 'Member',
		},
		orgBinding: { org: { id: teamOrgId, slug: 'kody' }, role: 'member' },
	})
}

async function setFromLocalRun(
	teamPlan: 'free' | 'pro',
	serverTiming?: Array<ServerTimingEntry>,
) {
	const db = createDb(teamPlan)
	const { env, writeLimits } = createEnv(db)
	const callerContext = memberInTeamOrg()
	const request = requireMcpRequest(callerContext)
	expect(request.org.id).toBe(teamOrgId)
	const binding = await signLocalExecutePackageBinding({
		env,
		packageId,
		subject: {
			org: request.org.id,
			actor: request.actor?.userId ?? null,
		},
	})
	const tools = await createCapabilityProxyPackageHostTools({
		env,
		callerContext,
		serverTiming,
	})
	const result = tools.packageStorageSet?.({
		packageId: binding,
		key: 'cursor',
		value: 'next',
	})
	return { result, writeLimits }
}

test('a member running a Pro org package locally gets the org storage limit', async () => {
	const { result, writeLimits } = await setFromLocalRun('pro')
	await expect(result).resolves.toEqual({ ok: true })
	expect(writeLimits).toHaveLength(1)
	expect(writeLimits[0]).toBeGreaterThan(usedBytes)
})

test('storage set reports authority, live limit, usage and write RPC phases', async () => {
	const timing: Array<ServerTimingEntry> = []
	const { result } = await setFromLocalRun('pro', timing)
	await expect(result).resolves.toEqual({ ok: true })
	const names = timing.map(({ name }) => name)
	expect(names.filter((name) => !name.startsWith('storage_usage_'))).toEqual([
		'storage_authority',
		'storage_limit',
		'storage_usage',
		'storage_set_setup',
		'storage_set_post_write',
		'storage_set_rpc',
	])
	expect(
		names.filter((name) => name.startsWith('storage_usage_')).sort(),
	).toEqual(['storage_usage_inventory', 'storage_usage_meter'])
	expect(listUserStorageBucketUsage).toHaveBeenCalledWith(
		expect.objectContaining({ serverTiming: timing }),
	)
})

test('storage set reports a probe for an outside bucket without an estimate', async () => {
	vi.mocked(listUserStorageBucketUsage).mockResolvedValueOnce([
		{ storageId: 'package:other', kind: 'package', estimatedBytes: null },
	])
	const timing: Array<ServerTimingEntry> = []
	const { result } = await setFromLocalRun('pro', timing)
	await expect(result).resolves.toEqual({ ok: true })
	expect(timing.map(({ name }) => name)).toContain('storage_usage_probe')
})

test('inventory timing keeps SQL metadata and distinguishes application and binding retries', async () => {
	const service = await vi.importActual<typeof StorageBucketsService>(
		'#worker/storage-buckets/service.ts',
	)
	const all = vi
		.fn()
		.mockRejectedValueOnce(new Error('D1_ERROR: SQLITE_BUSY'))
		.mockResolvedValueOnce({
			meta: {
				duration: 2,
				timings: { sql_duration_ms: 0.125 },
				served_by_region: 'WNAM',
				served_by_primary: false,
				rows_read: 9,
				total_attempts: 3,
			},
			results: [
				{ storageId: 'package:one', kind: 'package', estimatedBytes: 4096 },
			],
		})
	const env = {
		APP_DB: { prepare: () => ({ bind: () => ({ all }) }) },
	} as unknown as Env
	const serverTiming: Array<ServerTimingEntry> = []
	await expect(
		service.listUserStorageBucketEstimates({
			env,
			userId: ownerIdFromStored(teamOrgId),
			serverTiming,
		}),
	).resolves.toEqual([
		{ storageId: 'package:one', kind: 'package', estimatedBytes: 4096 },
	])
	expect(all).toHaveBeenCalledTimes(2)
	expect(formatServerTimingHeader(serverTiming)).toBe(
		'storage_inventory_sql;dur=0.125, storage_inventory_region;dur=0;desc="WNAM", storage_inventory_primary;dur=0, storage_inventory_rows_read;dur=9, storage_inventory_d1_retries;dur=2, storage_inventory_retries;dur=1, storage_inventory_backoff;dur=150',
	)
})

test('a member running a Free org package locally stays on the Free limit', async () => {
	const { result } = await setFromLocalRun('free')
	await expect(result).rejects.toThrow(
		/"free" plan allows at most 16777216 storage bytes/,
	)
})

test('the capability proxy attributes SQL batch inspection CPU to the team org', async () => {
	const { env } = createEnv(createDb('pro'))
	const callerContext = memberInTeamOrg()
	const request = requireMcpRequest(callerContext)
	const binding = await signLocalExecutePackageBinding({
		env,
		packageId,
		subject: { org: request.org.id, actor: request.actor?.userId ?? null },
	})
	const tail = { fetch: vi.fn() } as unknown as Fetcher
	const DynamicWorkerUsageTail = vi.fn(() => tail)
	const inspectBatchQueries = vi.fn(async () => [null])
	const workers: Array<WorkerLoaderWorkerCode> = []
	Object.assign(env, {
		LOADER: {
			get(_id: string, factory: () => WorkerLoaderWorkerCode) {
				workers.push(factory())
				return {
					getEntrypoint: () => ({
						identity: () => teamOrgId,
						inspectBatchQueries,
					}),
				}
			},
		},
	})
	vi.stubGlobal('__KODY_ORG_HOST_SOURCE__', 'fixture')
	try {
		const ctx = {
			env,
			callerContext,
			principal: { kind: 'mcp' },
			loopbackExports: { DynamicWorkerUsageTail },
		} as unknown as ApiInvocationContext
		const response = await runCapabilityProxyCall({
			ctx,
			call: {
				path: ['kody', 'packageStorageSqlBatch'],
				args: [{ packageId: binding, statements: [{ query: 'SELECT 1' }] }],
			},
		})
		expect(response.result).toEqual([{ rows: [{ value: 1 }] }])
		expect(inspectBatchQueries).toHaveBeenCalledExactlyOnceWith(teamOrgId, [
			'SELECT 1',
		])
		expect(DynamicWorkerUsageTail).toHaveBeenCalledExactlyOnceWith({
			props: {
				userId: teamOrgId,
				workerId: 'org-host',
				capabilityProxyOrgHost: { route: 'org_host' },
			},
		})
		expect(workers[0]?.tails).toEqual([tail])
	} finally {
		vi.unstubAllGlobals()
	}
})
