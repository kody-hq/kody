import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { kvValueMaxBytes } from '#worker/chunked-kv.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import {
	buildPublishedCredentialNeedsKvKey,
	buildPublishedSourceManifestSnapshotKvKey,
	buildPublishedSourceSnapshotKvKey,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { transferArtifactKey } from '#worker/package-runtime/transfer-artifact-keys.ts'
import { adminPackageCredentialSupplierInventoryCapability } from './admin-package-credential-supplier-inventory.ts'

const missingChunks = JSON.stringify({
	publishedPayloadChunks: 1,
	hash: 'a'.repeat(64),
	byteLength: kvValueMaxBytes + 1,
})

function inventoryFixture(transferId?: string) {
	const db = new DatabaseSync(':memory:')
	db.exec(`
		CREATE TABLE saved_packages (id TEXT PRIMARY KEY, user_id TEXT, source_id TEXT, deleted_at TEXT);
		CREATE TABLE entity_sources (
			id TEXT PRIMARY KEY, user_id TEXT, entity_kind TEXT,
			published_commit TEXT, serving_commit TEXT, deleted_at TEXT
		);
		CREATE TABLE credential_mappings (org_id TEXT, package_id TEXT, need_key TEXT, target TEXT);
		INSERT INTO saved_packages VALUES
			('pkg-a', 'owner', 'source-a', NULL),
			('pkg-b', 'owner', 'source-b', NULL),
			('pkg-c', 'owner', 'source-c', NULL),
			('pkg-d', 'owner', 'source-d', 'deleted'),
			('pkg-e', 'owner', 'source-e', NULL);
		INSERT INTO entity_sources VALUES
			('source-a', 'owner', 'package', 'new', 'live', NULL),
			('source-b', 'owner', 'package', 'old', NULL, NULL),
			('source-c', 'owner', 'package', NULL, NULL, NULL),
			('source-d', 'owner', 'package', 'old', NULL, NULL),
			('source-e', 'owner', 'package', 'old', NULL, 'deleted');
		INSERT INTO credential_mappings VALUES
			('owner', 'pkg-a', 'shared', 'mine'),
			('owner', 'pkg-a', 'shared', 'enablement'),
			('owner', 'pkg-a', 'shared', 'org'),
			('owner', 'pkg-a', 'inherited', 'enablement'),
			('owner', 'pkg-a', 'personal', 'mine'),
			('other-owner', 'pkg-a', 'shared', 'mine');
	`)
	for (const migration of [
		'0457-org-transfer-staging.sql',
		'0458-org-transfer-artifacts.sql',
		'0460-org-transfer-reconciliation.sql',
	]) {
		db.exec(
			readFileSync(
				new URL(`../../../../migrations/${migration}`, import.meta.url),
				'utf8',
			),
		)
	}
	if (transferId) {
		db.prepare(`INSERT INTO org_transfer_staging
			(transfer_id, source_owner_id, target_owner_id, fingerprint, storage_ids_json, expires_at_ms, state)
			VALUES (?, 'prior-owner', 'owner', 'fingerprint', '[]', 100, 'committed')`).run(
			transferId,
		)
		db.prepare(`INSERT INTO org_transfer_artifact_publications
			(source_id, published_commit, transfer_id) VALUES ('source-a', 'new', ?)`).run(
			transferId,
		)
	}
	db.exec('PRAGMA query_only = ON')
	const { kv, store } = createMemoryKvNamespace()
	const put = vi.spyOn(kv, 'put')
	const del = vi.spyOn(kv, 'delete')
	const get = vi.spyOn(kv, 'get')
	const queries: Array<string> = []
	const env = {
		APP_DB: createD1FromSqlite(db, { queries }),
		BUNDLE_ARTIFACTS_KV: kv,
	} as Env
	const caller = (email = 'admin@example.com') =>
		createMcpCallerContext({
			baseUrl: 'https://example.com',
			source: { kind: 'mcp-oauth' },
			user: {
				userId: personIdFromStored(testStableUserIdFromEmail(email)),
				email,
				displayName: 'Admin',
				roles: ['admin'],
			},
		})
	return { env, store, get, put, del, queries, callerContext: caller(), caller }
}

test.each([undefined, 'transfer'])(
	'pages serving and latest inventory, counts mappings once, and does not write or recover (transfer: %s)',
	async (transferId) => {
		const { env, store, get, put, del, queries, callerContext } =
			inventoryFixture(transferId)
		const live = { sourceId: 'source-a', publishedCommit: 'live' }
		const latest = { sourceId: 'source-a', publishedCommit: 'new' }
		const slot = {
			provider: 'sample',
			description: 'Connection',
			multiple: false,
		}
		store.set(
			buildPublishedSourceSnapshotKvKey(live),
			JSON.stringify({
				...live,
				version: 1,
				manifestPath: 'sub/package.json',
				sourceRoot: 'sub',
				files: {
					'sub/package.json': JSON.stringify({
						kody: {
							credentials: { shared: { ownerCredentialForVisitors: true } },
							app: {
								visitorNeeds: {
									person: { credential: 'personal' },
									data: { capability: 'exampleCapability' },
								},
							},
						},
					}),
					'sub/index.ts': 'kody.visitorNeed({ need: "data" })',
				},
			}),
		)
		store.set(
			buildPublishedCredentialNeedsKvKey(live),
			JSON.stringify([
				{ ...slot, key: 'shared', ownerCredentialForVisitors: true },
				{
					...slot,
					key: 'inherited',
					supplier: 'publisher',
					from: 'dependency',
				},
			]),
		)
		store.set(
			transferArtifactKey(
				buildPublishedSourceManifestSnapshotKvKey(latest),
				transferId,
			),
			JSON.stringify({
				...latest,
				version: 1,
				manifestContent: JSON.stringify({
					kody: {
						credentials: {
							shared: { supplier: 'publisher' },
							personal: { supplier: 'executor', required: false },
						},
					},
				}),
			}),
		)
		store.set(
			buildPublishedCredentialNeedsKvKey(latest),
			JSON.stringify([
				{ ...slot, key: 'shared' },
				{ ...slot, key: 'personal', supplier: 'executor' },
			]),
		)
		const context = { env, callerContext }
		const first =
			await adminPackageCredentialSupplierInventoryCapability.handler(
				{ limit: 1 },
				context,
			)
		expect(first).toMatchObject({
			complete: false,
			nextCursor: 1,
			counts: {
				packages: 1,
				uniqueVersions: 2,
				packagesWithServingCommitDifferentFromLatest: 1,
				packagesWithExplicitSuppliers: 1,
				packagesWithOwnerAlias: 1,
				packagesWithVisitorNeeds: 1,
				personalMappingsOnPublisherNeeds: 1,
				triggerMappingsOnPublisherNeeds: 2,
				serving: {
					versions: 1,
					ownerAliasNeeds: 1,
					visitorCredentialNeeds: 1,
					visitorCapabilityNeeds: 1,
					versionsWithDirectVisitorNeedCalls: 1,
					closureMissing: 0,
					closuresWithOwnerAlias: 1,
					supplierVersionsWithIncompleteClosure: 0,
				},
				latest: {
					versions: 1,
					executorNeeds: 1,
					publisherNeeds: 1,
					supplierVersionsWithIncompleteClosure: 1,
				},
			},
		})
		const next =
			await adminPackageCredentialSupplierInventoryCapability.handler(
				{ cursor: first.nextCursor, limit: 1 },
				context,
			)
		expect(next).toMatchObject({
			complete: true,
			nextCursor: null,
			counts: {
				packages: 1,
				uniqueVersions: 1,
				packagesWithServingCommitDifferentFromLatest: 0,
				serving: { manifestUnavailable: 1, closureMissing: 1 },
				latest: { manifestUnavailable: 1, closureMissing: 1 },
			},
		})
		expect(JSON.stringify([first, next])).not.toMatch(
			/pkg-[ab]|source-[ab]|shared|dependency/,
		)
		expect(queries).toHaveLength(3)
		expect(queries.every((sql) => sql.startsWith('SELECT '))).toBe(true)
		expect(
			get.mock.calls.every(([, options]) => typeof options !== 'object'),
		).toBe(true)
		expect(put).not.toHaveBeenCalled()
		expect(del).not.toHaveBeenCalled()
	},
)

test('counts unavailable visitor scans, missing supplier closures, and corrupt closures separately', async () => {
	const { env, store, callerContext } = inventoryFixture()
	const commit = { sourceId: 'source-a', publishedCommit: 'new' }
	store.set(
		buildPublishedSourceManifestSnapshotKvKey(commit),
		JSON.stringify({
			...commit,
			version: 1,
			manifestContent: JSON.stringify({
				kody: {
					credentials: { personal: { supplier: 'executor' } },
					app: { visitorNeeds: { data: { capability: 'exampleCapability' } } },
				},
			}),
		}),
	)
	store.set(
		buildPublishedCredentialNeedsKvKey({
			sourceId: 'source-a',
			publishedCommit: 'live',
		}),
		'{',
	)
	const result =
		await adminPackageCredentialSupplierInventoryCapability.handler(
			{ limit: 1 },
			{ env, callerContext },
		)
	expect(result.counts.serving).toMatchObject({
		closureMissing: 0,
		closureInvalid: 1,
	})
	expect(result.counts.latest).toMatchObject({
		closureMissing: 1,
		closureInvalid: 0,
		supplierVersionsWithMissingClosure: 1,
		supplierVersionsWithIncompleteClosure: 0,
		visitorCapabilityNeeds: 1,
		visitorCapabilityCallScanUnchecked: 1,
	})
})

test.each([
	{
		source:
			'((kody as typeof kody).visitorNeed as CallableFunction)({ need: "data" })',
		calls: 1,
	},
	{ source: 'kody[visitorNeed]({ need: "data" })', calls: 0 },
])(
	'falls back from incomplete artifacts and scans visitor calls: $source',
	async ({ source, calls }) => {
		const { env, store, callerContext, put, del } = inventoryFixture()
		const live = { sourceId: 'source-a', publishedCommit: 'live' }
		store.set(buildPublishedCredentialNeedsKvKey(live), missingChunks)
		store.set(buildPublishedSourceManifestSnapshotKvKey(live), missingChunks)
		store.set(
			buildPublishedSourceSnapshotKvKey(live),
			JSON.stringify({
				...live,
				version: 1,
				manifestPath: 'package.json',
				sourceRoot: '',
				files: {
					'package.json': JSON.stringify({
						kody: {
							app: { visitorNeeds: { data: { capability: 'example' } } },
						},
					}),
					'index.ts': source,
				},
			}),
		)
		const result =
			await adminPackageCredentialSupplierInventoryCapability.handler(
				{ limit: 1 },
				{ env, callerContext },
			)
		expect(result.counts.serving).toMatchObject({
			manifestUnavailable: 0,
			closureInvalid: 1,
			closureMissing: 0,
			versionsWithDirectVisitorNeedCalls: calls,
			visitorCapabilityCallScanUnchecked: 0,
		})
		expect(put).not.toHaveBeenCalled()
		expect(del).not.toHaveBeenCalled()
	},
)

test('refuses deferred site access before reading or auditing a background run-now', async () => {
	const { env, callerContext, caller, queries, get, put } = inventoryFixture()
	await expect(
		adminPackageCredentialSupplierInventoryCapability.handler(
			{},
			{
				env,
				callerContext: {
					...callerContext,
					executionOrigin: 'background',
					request: caller('different@example.com').request,
				},
			},
		),
	).rejects.toThrow('requires direct site access')
	expect(queries).toEqual([])
	expect(get).not.toHaveBeenCalled()
	expect(put).not.toHaveBeenCalled()
})
