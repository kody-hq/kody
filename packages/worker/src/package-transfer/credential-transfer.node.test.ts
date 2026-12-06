import {
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import {
	pruneCredentialMappingsAfterPublish,
	prunePublishedCredentialMappings,
} from '#worker/repo/prune-published-credential-mappings.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import {
	decryptSecretValue,
	encryptSecretValue,
	userSecretContext,
} from '#mcp/secrets/crypto.ts'
import { runOrgResourceTransfer } from '#worker/org-transfer/apply.ts'
import { adminStaleCredentialMappingsCleanupCapability } from '#mcp/capabilities/admin/admin-stale-credential-mappings-cleanup.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	buildPublishedCredentialNeedsKvKey,
	buildPublishedSourceManifestSnapshotKvKey,
	buildPublishedSourceSnapshotKvKey,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import type { PackageTransferDetails } from '#worker/package-transfer/review.ts'
import {
	credentialUseScannerVersion,
	packageTransferCredentialUseBudget,
} from '#worker/package-transfer/credential-use.ts'
import {
	credentialUseUnknownFinding,
	driveCredentialSourceUsageScan,
	scanCredentialSourceUsage,
} from '#worker/package-transfer/credentials.ts'
import {
	orgTransferApplyMaxScanPages,
	runOrgTransferApply,
} from '#worker/package-transfer/apply-workflow.ts'
import {
	credentialTransferApplyScanBudgetMs,
	movedPackagesCredentialUse,
	packageTransferDryRunBudgetMs,
	packageTransferScope,
} from '#worker/package-transfer/run.ts'
import {
	createEffects,
	dst,
	env as cryptoEnv,
	expectNoSecretMaterial,
	now,
	pkgA,
	pkgB,
	pkgC,
	plaintexts,
	seed,
	src,
} from '#worker/test-support/org-transfer.ts'

vi.mock('#mcp/memory/memory-vectorize.ts', () => ({
	memoryVectorId: (memoryId: string) => `memory_${memoryId}`,
	deleteMemoryVector: vi.fn(async () => {}),
	upsertMemoryVector: vi.fn(async () => {}),
}))

vi.mock('#worker/package-registry/source.ts', async (importOriginal) => ({
	...(await importOriginal<
		typeof import('#worker/package-registry/source.ts')
	>()),
	loadServingPackageManifestBySourceId: async () => ({
		manifest: { kody: {} },
	}),
}))

vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({ listJobsForUser: async () => [] }),
}))

vi.mock('#worker/mcp-client/hub-transfer.ts', () => ({
	mcpClientHubTransferStub: () => ({
		listServerIdsForTransfer: async () => [],
	}),
}))

const kvValues = new Map<string, string>()
let artifactWrites = 0
const kvGets: Array<string> = []
// A fake clock the bundle reads advance, so a test can make reads as slow
// as production's without waiting.
let clockMs = 0
let msPerRead = 0
const slowClock = () => clockMs
const kv = {
	get: async (key: string, type?: string) => {
		kvGets.push(key)
		clockMs += msPerRead
		const value = kvValues.get(key) ?? null
		if (value !== null && type === 'stream') return new Blob([value]).stream()
		return value !== null && type === 'json' ? JSON.parse(value) : value
	},
} as unknown as KVNamespace
const cacheValues = new Map<
	string,
	{ value: string; ttl: number | undefined }
>()
const cacheKv = {
	get: async (key: string, type?: string) => {
		const value = cacheValues.get(key)?.value ?? null
		return value !== null && type === 'json' ? JSON.parse(value) : value
	},
	put: async (
		key: string,
		value: string,
		options?: { expirationTtl?: number },
	) => {
		cacheValues.set(key, { value, ttl: options?.expirationTtl })
	},
} as unknown as KVNamespace

beforeEach(() => {
	kvValues.clear()
	kvGets.length = 0
	cacheValues.clear()
	clockMs = 0
	msPerRead = 0
})

/** `src` is Brad's personal org; he owns `dst` too. */
async function seedCredential() {
	const seeded = await seed()
	const { sqlite } = seeded
	sqlite
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id)
			 VALUES ('bradhave', 'brad@example.com', 'x', 'person-brad', ?)`,
		)
		.run(src)
	sqlite.exec(
		`INSERT INTO user_roles (user_id, role_id)
		 SELECT u.id, r.id FROM users u, roles r
		 WHERE u.stable_user_id = 'person-brad' AND r.name = 'admin'`,
	)
	sqlite
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, 'person-brad', 'owner', ?)`,
		)
		.run(src, now)
	sqlite
		.prepare(
			`UPDATE secret_entries SET
				allowed_hosts = '["api.example.com"]',
				allowed_packages = ?,
				placement_json = '{"header":"Authorization"}',
				provider = 'example',
				updated_at = ?
			 WHERE name = 'API_KEY'`,
		)
		.run(JSON.stringify([pkgA]), now)
	const credentialId = idOf(sqlite, 'API_KEY')
	sqlite
		.prepare(
			`INSERT INTO credential_local_read_settings (credential_id, org_id, enabled, updated_at) VALUES (?, ?, 1, ?)`,
		)
		.run(credentialId, src, now)
	sqlite
		.prepare(
			`INSERT INTO credential_fill_placement_opt_ins (credential_id, query, path, body, source, updated_at)
			 VALUES (?, 1, 0, 0, 'owner', ?)`,
		)
		.run(credentialId, now)
	// Every source package has a published bundle and a needs closure.
	for (const kodyId of ['alpha', 'beta', 'gamma']) {
		insertArtifact(sqlite, { kodyId })
	}
	return { ...seeded, credentialId }
}

function idOf(sqlite: DatabaseSync, name: string) {
	const row = sqlite
		.prepare(`SELECT id FROM secret_entries WHERE name = ?`)
		.get(name) as { id: string }
	return row.id
}

function insertArtifact(
	sqlite: DatabaseSync,
	input: {
		kodyId: string
		code?: string
		dependencies?: Array<Record<string, unknown>>
		needs?: Array<unknown>
		kind?: 'importable-module' | 'module'
	},
) {
	const sourceId = `src-${input.kodyId}`
	const kvKey = `kv-${input.kodyId}`
	sqlite
		.prepare(`DELETE FROM published_bundle_artifacts WHERE source_id = ?`)
		.run(sourceId)
	sqlite
		.prepare(
			`INSERT INTO published_bundle_artifacts (
				id, user_id, source_id, published_commit, artifact_kind, entry_point,
				kv_key, dependencies_json, created_at, updated_at
			) VALUES (?, ?, ?, 'commit-1', ?, 'index.ts', ?, ?, ?, ?)`,
		)
		.run(
			`artifact-${input.kodyId}`,
			src,
			sourceId,
			input.kind ?? 'importable-module',
			kvKey,
			JSON.stringify(input.dependencies ?? []),
			now,
			new Date(Date.parse(now) + (artifactWrites += 1)).toISOString(),
		)
	kvValues.set(kvKey, input.code ?? 'export default () => 1')
	kvValues.set(
		buildPublishedCredentialNeedsKvKey({
			sourceId,
			publishedCommit: 'commit-1',
		}),
		JSON.stringify(input.needs ?? []),
	)
}

const gammaDependency = {
	sourceId: 'src-gamma',
	publishedCommit: 'commit-1',
	kodyId: 'gamma',
	packageName: '@bradhave/gamma',
	packageId: pkgC,
}

function declareExampleNeed(sqlite: DatabaseSync, kodyId: string) {
	insertArtifact(sqlite, {
		kodyId,
		needs: [
			{
				key: 'example',
				provider: 'example',
				description: 'API.',
				multiple: false,
			},
		],
	})
}

async function transfer(input: {
	db: D1Database
	from: OwnerId
	to: OwnerId
	credentialIds: Array<string>
	packageIds?: Array<string>
	mode: 'dry-run' | 'apply'
	expectedFingerprint?: string
	nowMs?: () => number
}) {
	return await runOrgResourceTransfer({
		db: input.db,
		effects: createEffects({ db: input.db, calls: [], backups: [] }),
		actorUserId: 'person-brad',
		fromOrgId: input.from,
		toOrgId: input.to,
		mode: input.mode,
		skipOrphans: false,
		expectedFingerprint: input.expectedFingerprint,
		scope: {
			...packageTransferScope({
				env: {
					APP_DB: input.db,
					BUNDLE_ARTIFACTS_KV: kv,
					CREDENTIAL_USE_CACHE_KV: cacheKv,
					...cryptoEnv,
				} as unknown as Env,
				baseUrl: 'https://kody.test',
				packageIds: input.packageIds ?? [],
				credentialIds: input.credentialIds,
				transferId: `transfer-${crypto.randomUUID()}`,
				nowMs: input.nowMs,
			}),
			freezeStorage: undefined,
		},
	})
}

function testEnv(db: D1Database) {
	return {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: kv,
		CREDENTIAL_USE_CACHE_KV: cacheKv,
		...cryptoEnv,
	} as unknown as Env
}

async function scanUsage(input: {
	db: D1Database
	credentialIds: Array<string>
	packageIds?: Array<string>
	cursor?: string | null
	budget?: Parameters<typeof scanCredentialSourceUsage>[0]['budget']
	nowMs?: () => number
}) {
	return await scanCredentialSourceUsage({
		env: testEnv(input.db),
		from: { id: src, slug: 'bradhave' },
		credentialIds: new Set(input.credentialIds),
		packageIds: new Set(input.packageIds ?? []),
		cursor: input.cursor ?? null,
		budget: input.budget,
		nowMs: input.nowMs,
	})
}

function scopeOf(result: { summary: { scope?: Record<string, unknown> } }) {
	return result.summary.scope as PackageTransferDetails
}

test('a personal secret moves to an org, keeps its id and limits, and never surfaces its value', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	expect(planned.refusals).toEqual([])
	expect(planned.summary.secrets).toEqual([
		{ scope: 'user', binding: '', name: 'API_KEY' },
	])
	const credential = scopeOf(planned).credential_transfer!.credentials[0]!
	expect(credential).toMatchObject({
		id: credentialId,
		name: 'API_KEY',
		from_owner: 'personal',
		to_owner: 'org',
		allowed_hosts: ['api.example.com'],
		allowed_packages: [pkgA],
		placement: { header: 'Authorization' },
		fill_placement_opt_in: {
			query: true,
			path: false,
			body: false,
			source: 'owner',
		},
		local_reads: 'reset_off',
		raw_signing: 'off',
	})
	expect(
		(await scanUsage({ db, credentialIds: [credentialId] })).unknown,
	).toEqual([])
	expect(planned.summary.warnings.map((finding) => finding.code)).toContain(
		'credential_setting_reset',
	)
	expectNoSecretMaterial(JSON.stringify(planned), sqlite)

	const applied = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'apply',
		expectedFingerprint: planned.fingerprint,
	})
	expect(applied.failure).toBeNull()
	expect(applied.outcome).toBe('applied')
	expectNoSecretMaterial(JSON.stringify(applied), sqlite)

	const moved = sqlite
		.prepare(
			`SELECT e.id, e.encrypted_value, e.allowed_hosts,
				e.allowed_packages, e.placement_json, e.provider, b.user_id, b.scope
			 FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id
			 WHERE e.name = 'API_KEY'`,
		)
		.get() as Record<string, string>
	expect(moved).toMatchObject({
		id: credentialId,
		allowed_hosts: '["api.example.com"]',
		allowed_packages: JSON.stringify([pkgA]),
		placement_json: '{"header":"Authorization"}',
		provider: 'example',
		user_id: dst,
		scope: 'user',
	})
	expect(
		await decryptSecretValue(
			cryptoEnv,
			moved.encrypted_value!,
			userSecretContext(dst),
		),
	).toBe(plaintexts.userSecret)
	// The rest of the personal bucket stays.
	expect(
		sqlite
			.prepare(`SELECT user_id FROM secret_buckets WHERE id = 'bucket-user'`)
			.get(),
	).toEqual({ user_id: src })
	expect(
		sqlite
			.prepare(`SELECT COUNT(*) AS n FROM credential_local_read_settings`)
			.get(),
	).toEqual({ n: 0 })
	expect(
		sqlite
			.prepare(`SELECT credential_id FROM credential_fill_placement_opt_ins`)
			.all(),
	).toEqual([{ credential_id: credentialId }])
	const audit = JSON.stringify(
		sqlite.prepare(`SELECT * FROM org_audit_outbox`).all(),
	)
	expect(audit).toContain('org.credentials_transferred_out')
	expect(audit).toContain('org.credentials_transferred_in')
	expect(audit).toContain(credentialId)
	expectNoSecretMaterial(audit, sqlite)

	// Reverse: back into the personal org's own bucket.
	const back = await transfer({
		db,
		from: dst,
		to: src,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	expect(back.refusals).toEqual([])
	expect(scopeOf(back).credential_transfer!.credentials[0]).toMatchObject({
		from_owner: 'org',
		to_owner: 'personal',
		allowed_hosts: ['api.example.com'],
		local_reads: 'off',
	})
	const reversed = await transfer({
		db,
		from: dst,
		to: src,
		credentialIds: [credentialId],
		mode: 'apply',
		expectedFingerprint: back.fingerprint,
	})
	expect(reversed.outcome).toBe('applied')
	const restored = sqlite
		.prepare(
			`SELECT id, bucket_id, encrypted_value, allowed_hosts FROM secret_entries WHERE name = 'API_KEY'`,
		)
		.get() as Record<string, string>
	expect(restored).toMatchObject({
		id: credentialId,
		bucket_id: 'bucket-user',
		allowed_hosts: '["api.example.com"]',
	})
	expect(
		await decryptSecretValue(
			cryptoEnv,
			restored.encrypted_value!,
			userSecretContext(src),
		),
	).toBe(plaintexts.userSecret)
})

test('a credential that something left in the source still uses is refused', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareExampleNeed(sqlite, 'beta')
	sqlite
		.prepare(
			`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at)
			 VALUES ('map-beta', ?, ?, 'example', 'org', ?, ?, ?)`,
		)
		.run(src, pkgB, JSON.stringify([credentialId]), now, now)
	sqlite
		.prepare(
			`INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type, subject_id, preset, created_by_user_id, created_at, updated_at)
			 VALUES ('grant-1', ?, 'credential', ?, 'user', 'person-ann', 'use', 'person-brad', ?, ?)`,
		)
		.run(src, credentialId, now, now)
	sqlite
		.prepare(
			`INSERT INTO credential_org_grants (credential_id, user_id, org_id, created_at) VALUES (?, 'person-brad', 'org-other', ?)`,
		)
		.run(credentialId, now)
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	const users = scopeOf(planned).credential_transfer!.source_users
	expect(users.map((user) => user.kind).toSorted()).toEqual([
		'grant',
		'mapping',
		'org_grant',
	])
	expect(planned.refusals.map((finding) => finding.code)).toEqual([
		'credential_used_in_source',
		'credential_used_in_source',
		'credential_used_in_source',
	])
	const applied = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'apply',
		expectedFingerprint: planned.fingerprint,
	})
	expect(applied.outcome).toBe('refused')
	expect(
		sqlite
			.prepare(
				`SELECT b.user_id FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id WHERE e.id = ?`,
			)
			.get(credentialId),
	).toEqual({ user_id: src })
})

test('a source package that uses the secret through an imported package blocks the move', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	insertArtifact(sqlite, {
		kodyId: 'gamma',
		code: `export const send = () => fetch('https://api.example.com', { headers: { authorization: 'Bot {{secret:API_KEY}}' } })`,
	})
	insertArtifact(sqlite, { kodyId: 'beta', dependencies: [gammaDependency] })
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	// The scan is outside the plan, so the dry run itself has no refusal.
	expect(planned.refusals).toEqual([])
	const usage = await scanUsage({ db, credentialIds: [credentialId] })
	expect(usage.next_cursor).toBeNull()
	expect(usage.source_users.map((user) => user.subject).toSorted()).toEqual([
		'@bradhave/beta through @bradhave/gamma',
		'@bradhave/gamma',
	])
	expect(usage.blockers.map((finding) => finding.code)).toContain(
		'credential_used_in_source',
	)
	const applied = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'apply',
		expectedFingerprint: planned.fingerprint,
	})
	expect(applied.applied).toBe(false)
	expect(applied.refusals.map((finding) => finding.code)).toContain(
		'credential_used_in_source',
	)

	// Moving the users in the same batch clears it.
	const batchUsage = await scanUsage({
		db,
		credentialIds: [credentialId],
		packageIds: [pkgB, pkgC],
	})
	expect(batchUsage.blockers).toEqual([])
	expect(batchUsage.unknown).toEqual([])
})

test('an import pinned to a pruned dependency commit reads the dependency serving bundle', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	insertArtifact(sqlite, {
		kodyId: 'gamma',
		code: `const token = '{{secret:API_KEY}}'`,
	})
	// Retention dropped gamma's commit-0 artifact; beta still pins it.
	insertArtifact(sqlite, {
		kodyId: 'beta',
		dependencies: [{ ...gammaDependency, publishedCommit: 'commit-0' }],
	})
	const usage = await scanUsage({
		db,
		credentialIds: [credentialId],
		packageIds: [pkgC],
	})
	expect(usage.unknown).toEqual([])
	expect(usage.source_users.map((user) => user.subject)).toEqual([
		'@bradhave/beta through @bradhave/gamma',
	])
})

test('an import of a dependency published before importable-module artifacts reads its module bundle', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	insertArtifact(sqlite, {
		kodyId: 'gamma',
		code: `const token = '{{secret:API_KEY}}'`,
		kind: 'module',
	})
	insertArtifact(sqlite, { kodyId: 'beta', dependencies: [gammaDependency] })
	const usage = await scanUsage({
		db,
		credentialIds: [credentialId],
		packageIds: [pkgC],
	})
	expect(usage.unknown).toEqual([])
	expect(usage.source_users.map((user) => user.subject)).toEqual([
		'@bradhave/beta through @bradhave/gamma',
	])
})

test('a package dry run reports credentials used through imports, and unknown when unreadable', async () => {
	const { sqlite, db } = await seedCredential()
	insertArtifact(sqlite, {
		kodyId: 'gamma',
		code: `const token = '{{secret:API_KEY}}'`,
	})
	insertArtifact(sqlite, { kodyId: 'alpha', dependencies: [gammaDependency] })
	kvValues.delete(
		buildPublishedCredentialNeedsKvKey({
			sourceId: 'src-beta',
			publishedCommit: 'commit-1',
		}),
	)
	const { uses: use, warnings } = await movedPackagesCredentialUse({
		env: testEnv(db),
		fromOrgId: src,
		fromSlug: 'bradhave',
		toSlug: 'target',
		baseUrl: 'https://kody.test',
		packageIds: new Set([pkgA, pkgB]),
		movedCredentialIds: new Set(),
		budgetMs: packageTransferCredentialUseBudget.budgetMs,
	})
	expect(use.find((entry) => entry.package_id === pkgA)).toMatchObject({
		status: 'resolved',
		uses: [
			{
				credential: 'API_KEY',
				via: '@bradhave/gamma',
				how: 'name',
				ref: 'API_KEY',
			},
		],
	})
	expect(use.find((entry) => entry.package_id === pkgB)).toMatchObject({
		status: 'unknown',
		unknown_reason: 'no stored needs closure and no published source snapshot',
	})
	// An unknown is rescanned next time instead of cached for the TTL.
	const cachedStatuses = [...cacheValues.values()].map(
		(entry) => (JSON.parse(entry.value) as { status: string }).status,
	)
	expect(cachedStatuses).toContain('resolved')
	expect(cachedStatuses).not.toContain('unknown')
	const codes = warnings.map((finding) => finding.code)
	expect(codes).toContain('credential_stays_behind')
	expect(codes).toContain('credential_use_unknown')
})

test('a legacy publish can auto-resolve a moved credential from its snapshot and cache the result', async () => {
	const { db, credentialId } = await seedCredential()
	const artifact = { sourceId: 'src-beta', publishedCommit: 'commit-1' }
	kvValues.delete(buildPublishedCredentialNeedsKvKey(artifact))
	const snapshotKey = buildPublishedSourceSnapshotKvKey(artifact)
	kvValues.set(
		snapshotKey,
		JSON.stringify({
			version: 1,
			...artifact,
			manifestPath: 'apps/beta/package.json',
			sourceRoot: 'apps/beta',
			files: {
				'apps/beta/package.json': JSON.stringify({
					name: '@bradhave/beta',
					exports: { '.': './index.ts' },
					kody: {
						description: 'Example package.',
						credentials: { example: { kind: 'secret', description: 'API.' } },
					},
				}),
				'apps/beta/index.ts': 'export default () => 1',
			},
		}),
	)
	const input = { db, credentialIds: [credentialId], packageIds: [pkgA, pkgC] }
	const usage = await scanUsage(input)
	expect(usage.unknown).toEqual([])
	expect(usage.source_users).toEqual([
		expect.objectContaining({ subject: '@bradhave/beta', kind: 'code' }),
	])
	expect(usage.blockers.map((finding) => finding.code)).toEqual([
		'credential_used_in_source',
	])
	expect(kvGets.filter((key) => key === snapshotKey)).toHaveLength(1)
	expect(kvValues.has(buildPublishedCredentialNeedsKvKey(artifact))).toBe(false)
	expect((await scanUsage(input)).source_users).toEqual(usage.source_users)
	expect(kvGets.filter((key) => key === snapshotKey)).toHaveLength(1)
})

test('a large bundle with no credential use does not block transfer apply', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	insertArtifact(sqlite, {
		kodyId: 'alpha',
		code: 'x'.repeat(4 * 1024 * 1024 + 1),
	})
	const scan = await scanUsage({ db, credentialIds: [credentialId] })
	expect(scan.unknown).toEqual([])
	expect(scan.blockers).toEqual([])
	const options = { db, from: src, to: dst, credentialIds: [credentialId] }
	const planned = await transfer({ ...options, mode: 'dry-run' })
	const applied = await transfer({
		...options,
		mode: 'apply',
		expectedFingerprint: planned.fingerprint,
	})
	expect(applied.failure).toBeNull()
	expect(applied.outcome).toBe('applied')
})

test('republishing an import invalidates a legacy importer cache and apply digest', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const artifact = { sourceId: 'src-beta', publishedCommit: 'commit-1' }
	insertArtifact(sqlite, { kodyId: 'beta', dependencies: [gammaDependency] })
	kvValues.delete(buildPublishedCredentialNeedsKvKey(artifact))
	kvValues.set(
		buildPublishedSourceSnapshotKvKey(artifact),
		JSON.stringify({
			version: 1,
			...artifact,
			manifestPath: 'package.json',
			sourceRoot: '',
			files: {
				'package.json': JSON.stringify({
					name: '@bradhave/beta',
					exports: { '.': './index.ts' },
					kody: { description: 'Example package.' },
				}),
				'index.ts': "export { default } from 'kody:@bradhave/gamma'",
			},
		}),
	)
	const args = {
		env: testEnv(db),
		from: { id: src, slug: 'bradhave' },
		credentialIds: new Set([credentialId]),
		packageIds: new Set([pkgA, pkgC]),
		cursor: null,
	}
	const before = await scanCredentialSourceUsage(args)
	expect(before.unknown).toEqual([])
	expect(before.source_users).toEqual([])
	expect((await scanCredentialSourceUsage(args)).cached).toBe(1)
	sqlite.exec(
		"UPDATE entity_sources SET published_commit = 'commit-2' WHERE id = 'src-gamma'",
	)
	kvValues.set(
		buildPublishedCredentialNeedsKvKey({
			sourceId: 'src-gamma',
			publishedCommit: 'commit-2',
		}),
		JSON.stringify([
			{
				key: 'example',
				provider: 'example',
				description: 'API.',
				multiple: false,
			},
		]),
	)
	const digests = await scanCredentialSourceUsage({
		...args,
		digestsOnly: true,
	})
	expect(digests.digests).not.toEqual(before.digests)
	const after = await scanCredentialSourceUsage(args)
	expect(after.cached).toBe(0)
	expect(after.blockers.map((finding) => finding.code)).toContain(
		'credential_used_in_source',
	)
})

test('a package moving with its credential keeps its mapping and needs no reconnect', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareExampleNeed(sqlite, 'alpha')
	sqlite
		.prepare(
			`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at)
			 VALUES ('map-alpha', ?, ?, 'example', 'org', ?, ?, ?)`,
		)
		.run(src, pkgA, JSON.stringify([credentialId]), now, now)
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		packageIds: [pkgA],
		mode: 'dry-run',
	})
	expect(planned.refusals).toEqual([])
	expect(scopeOf(planned).credential_transfer!.mappings_moved).toEqual([
		{
			id: 'map-alpha',
			package: '@bradhave/alpha',
			need: 'example',
			target: 'org',
		},
	])
	expect(planned.summary.warnings.map((finding) => finding.code)).not.toContain(
		'credential_reconnect_needed',
	)
	const applied = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		packageIds: [pkgA],
		mode: 'apply',
		expectedFingerprint: planned.fingerprint,
	})
	expect(applied.failure).toBeNull()
	expect(applied.outcome).toBe('applied')
	expect(
		sqlite
			.prepare(`SELECT org_id, credential_ids_json FROM credential_mappings`)
			.all(),
	).toEqual([
		{ org_id: dst, credential_ids_json: JSON.stringify([credentialId]) },
	])
	const audit = JSON.stringify(
		sqlite.prepare(`SELECT * FROM org_audit_outbox`).all(),
	)
	expect(audit).toContain('org.packages_transferred_out')
})

test('name clashes, package-scoped Keys, unknown ids and drift are refused', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const packageKey = idOf(sqlite, 'PKG_TOKEN')
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId, packageKey, 'missing-id'],
		mode: 'dry-run',
	})
	expect(planned.refusals.map((finding) => finding.code).toSorted()).toEqual([
		'credential_not_in_source',
		'credential_not_movable',
	])

	const clean = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	// A widened host approval after the dry run is plan drift.
	sqlite
		.prepare(
			`UPDATE secret_entries SET allowed_hosts = '["*"]', updated_at = '2026-10-12T00:00:00.000Z' WHERE id = ?`,
		)
		.run(credentialId)
	const drifted = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'apply',
		expectedFingerprint: clean.fingerprint,
	})
	expect(drifted.outcome).toBe('refused')
	expect(drifted.refusals.map((finding) => finding.code)).toContain(
		'plan_drifted',
	)

	sqlite
		.prepare(
			`INSERT INTO secret_buckets (id, user_id, scope, binding_key) VALUES ('bucket-dst', ?, 'user', '')`,
		)
		.run(dst)
	sqlite
		.prepare(
			`INSERT INTO secret_entries (bucket_id, name, encrypted_value) VALUES ('bucket-dst', 'API_KEY', ?)`,
		)
		.run(
			await encryptSecretValue(
				cryptoEnv,
				'other-value',
				userSecretContext(dst),
			),
		)
	const clash = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	expect(clash.refusals.map((finding) => finding.code)).toEqual([
		'target_entry_exists',
	])
})

/**
 * Adds packages with real imports (shared helpers, chains, and a pin to a
 * pruned dependency commit), sized like @kentcdodds. Returns how many
 * packages then stay in the source.
 */
function seedLargeOrg(sqlite: DatabaseSync, packageCount: number) {
	const insertPackage = sqlite.prepare(
		`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
		 VALUES (?, ?, ?, ?, 'desc', ?)`,
	)
	const insertSource = sqlite.prepare(
		`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, created_at, updated_at)
		 VALUES (?, ?, 'package', ?, ?, 'commit-1', ?, ?)`,
	)
	const bulk = (index: number) => ({
		sourceId: `src-bulk-${index}`,
		publishedCommit: 'commit-1',
		kodyId: `bulk-${index}`,
		packageName: `@bradhave/bulk-${index}`,
	})
	sqlite.exec('BEGIN')
	for (let index = 0; index < packageCount; index += 1) {
		const kodyId = `bulk-${index}`
		insertPackage.run(
			crypto.randomUUID(),
			src,
			`@bradhave/${kodyId}`,
			kodyId,
			`src-${kodyId}`,
		)
		insertSource.run(`src-${kodyId}`, src, kodyId, `repo-${kodyId}`, now, now)
		// Real imports: shared helpers, chains, and a pin to a dependency
		// commit retention already pruned (the "no bundle" canary bug).
		const dependencies: Array<Record<string, unknown>> = []
		if (index % 3 === 0) {
			dependencies.push({ ...gammaDependency, publishedCommit: 'commit-0' })
		}
		if (index > 0) dependencies.push(bulk(index - 1))
		if (index > 10) dependencies.push(bulk(index % 10))
		insertArtifact(sqlite, {
			kodyId,
			code: `export const run = () => fetch('https://example.com', { headers: { authorization: '{{secret:OTHER_KEY}}' } })`,
			dependencies,
		})
	}
	sqlite.exec('COMMIT')
	return packageCount + 3
}

test('a credential dry run out of a kentcdodds-sized org is stable, pages to completion, and applies within budget', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const staying = seedLargeOrg(sqlite, 230)

	const startedAt = performance.now()
	const first = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	const second = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	expect(second.fingerprint).toBe(first.fingerprint)
	expect(first.refusals).toEqual([])

	// A small page budget forces several pages; the cursor drives it home.
	const pageBudget = { concurrency: 8, maxReads: 120, budgetMs: 25_000 }
	let cursor: string | null = null
	let pages = 0
	let scanned = 0
	do {
		const page: Awaited<ReturnType<typeof scanUsage>> = await scanUsage({
			db,
			credentialIds: [credentialId],
			cursor,
			budget: pageBudget,
		})
		expect(page.next_cursor).not.toBe(cursor)
		expect(page.unknown).toEqual([])
		expect(page.blockers).toEqual([])
		scanned += page.scanned
		cursor = page.next_cursor
		pages += 1
	} while (cursor !== null)
	expect(pages).toBeGreaterThan(1)
	expect(scanned).toBe(staying)
	expect(performance.now() - startedAt).toBeLessThan(
		packageTransferDryRunBudgetMs,
	)

	const applyStartedAt = performance.now()
	const applied = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'apply',
		expectedFingerprint: first.fingerprint,
	})
	expect(applied.refusals).toEqual([])
	expect(applied.applied).toBe(true)
	expect(performance.now() - applyStartedAt).toBeLessThan(
		credentialTransferApplyScanBudgetMs,
	)
})

test('apply on a kentcdodds-sized org with production-slow reads uses the dry run pages it cached and rescans only what changed', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const staying = seedLargeOrg(sqlite, 230)
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	expect(planned.refusals).toEqual([])

	// Nothing cached and reads at production speed: apply can't finish.
	cacheValues.clear()
	msPerRead = 150
	const uncached = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'apply',
		expectedFingerprint: planned.fingerprint,
		nowMs: slowClock,
	})
	expect(uncached.applied).toBe(false)
	const unscanned = uncached.refusals.find(
		(finding) => finding.code === 'credential_use_unscanned',
	)
	expect(unscanned?.message).toMatch(
		new RegExp(
			` (\\d+) of ${staying} package\\(s\\) staying there had no cached scan result`,
		),
	)
	expect(unscanned?.message).toContain(
		'passing credential_use_scan.next_cursor back as credentialUseCursor until it is null',
	)
	expect(Number(unscanned?.subject?.split(' ')[0])).toBeGreaterThan(0)

	// The dry run's pages, driven to completion, fill the cache.
	let cursor: string | null = null
	let pages = 0
	do {
		const page: Awaited<ReturnType<typeof scanUsage>> = await scanUsage({
			db,
			credentialIds: [credentialId],
			cursor,
			nowMs: slowClock,
		})
		expect(page.unknown).toEqual([])
		cursor = page.next_cursor
		pages += 1
	} while (cursor !== null)
	expect(pages).toBeGreaterThan(1)
	const keys = [...cacheValues.keys()]
	expect(keys.length).toBeGreaterThanOrEqual(staying)
	expect(
		keys.every((key) =>
			key.startsWith(`credential-use:v${credentialUseScannerVersion}:`),
		),
	).toBe(true)
	expect([...cacheValues.values()].every((entry) => entry.ttl === 86_400)).toBe(
		true,
	)
	const cachedText = [...cacheValues.values()]
		.map((entry) => entry.value)
		.join('\n')
	for (const value of Object.values(plaintexts)) {
		expect(cachedText).not.toContain(value)
	}

	// A mapping change after the dry run invalidates that one package only.
	const changed = sqlite
		.prepare(`SELECT id FROM saved_packages WHERE kody_id = 'bulk-5'`)
		.get() as { id: string }
	sqlite
		.prepare(
			`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at)
			 VALUES ('map-bulk-5', ?, ?, 'other', 'org', '["some-other-credential"]', ?, ?)`,
		)
		.run(src, changed.id, now, now)
	kvGets.length = 0
	const startedAt = clockMs
	const applied = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'apply',
		expectedFingerprint: planned.fingerprint,
		nowMs: slowClock,
	})
	expect(applied.refusals).toEqual([])
	expect(applied.applied).toBe(true)
	expect(kvGets.length).toBeGreaterThan(0)
	expect(kvGets.length).toBeLessThan(20)
	expect(clockMs - startedAt).toBeLessThan(credentialTransferApplyScanBudgetMs)
})

test('apply refuses while credential use in a source package is unknown', async () => {
	const { db, credentialId } = await seedCredential()
	kvValues.delete(
		buildPublishedCredentialNeedsKvKey({
			sourceId: 'src-beta',
			publishedCommit: 'commit-1',
		}),
	)
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	const usage = await scanUsage({ db, credentialIds: [credentialId] })
	expect(usage.unknown.map((entry) => entry.package)).toEqual([
		'@bradhave/beta',
	])
	const applied = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'apply',
		expectedFingerprint: planned.fingerprint,
	})
	expect(applied.applied).toBe(false)
	expect(applied.refusals.map((finding) => finding.code)).toContain(
		'credential_use_unknown',
	)
})

test('a second credential lands in the bucket the first transfer created', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const move = async (id: string) => {
		const planned = await transfer({
			db,
			from: src,
			to: dst,
			credentialIds: [id],
			mode: 'dry-run',
		})
		expect(planned.refusals).toEqual([])
		return await transfer({
			db,
			from: src,
			to: dst,
			credentialIds: [id],
			mode: 'apply',
			expectedFingerprint: planned.fingerprint,
		})
	}
	expect((await move(credentialId)).outcome).toBe('applied')
	sqlite
		.prepare(
			`INSERT INTO secret_entries (bucket_id, name, encrypted_value) VALUES ('bucket-user', 'SECOND_KEY', ?)`,
		)
		.run(
			await encryptSecretValue(
				cryptoEnv,
				'second-value',
				userSecretContext(src),
			),
		)
	const second = await move(idOf(sqlite, 'SECOND_KEY'))
	expect(second.failure).toBeNull()
	expect(second.outcome).toBe('applied')
	expect(
		sqlite
			.prepare(
				`SELECT DISTINCT bucket_id FROM secret_entries WHERE name IN ('API_KEY', 'SECOND_KEY')`,
			)
			.all(),
	).toHaveLength(1)
})

test('a partial trigger mapping and a webhook that names the secret block the move', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareExampleNeed(sqlite, 'alpha')
	sqlite
		.prepare(
			`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at)
			 VALUES ('map-alpha', ?, ?, 'example', 'org', ?, ?, ?)`,
		)
		.run(
			src,
			pkgA,
			JSON.stringify([credentialId, 'credential-staying']),
			now,
			now,
		)
	sqlite
		.prepare(
			`INSERT INTO webhook_endpoints (id, user_id, package_id, webhook_name, url_secret_hash, created_at, rotated_at, hmac_secret_name)
			 VALUES ('hook-beta', ?, ?, 'events', 'hash-beta', ?, ?, 'API_KEY')`,
		)
		.run(src, pkgB, now, now)
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		packageIds: [pkgA],
		mode: 'dry-run',
	})
	const codes = planned.refusals.map((finding) => finding.code)
	expect(codes).toContain('credential_mapping_partial')
	expect(
		scopeOf(planned).credential_transfer!.source_users.map((user) => user.kind),
	).toEqual(['webhook'])
	expect(scopeOf(planned).credential_transfer!.mappings_moved).toEqual([])
})

test('an undeclared mapping neither blocks a credential transfer nor follows a moved package', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	sqlite
		.prepare(
			`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at)
			 VALUES ('map-stale', ?, ?, 'removed', 'org', ?, ?, ?)`,
		)
		.run(src, pkgB, JSON.stringify([credentialId]), now, now)
	for (const packageIds of [[], [pkgB]]) {
		const plan = await transfer({
			db,
			from: src,
			to: dst,
			credentialIds: [credentialId],
			packageIds,
			mode: 'dry-run',
		})
		expect(plan.refusals).toEqual([])
		expect(scopeOf(plan).credential_transfer).toMatchObject({
			source_users: [],
			mappings_moved: [],
		})
	}
	const plan = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [],
		packageIds: [pkgB],
		mode: 'dry-run',
	})
	expect(scopeOf(plan).credentials).toEqual([])
})

test('publish prunes only undeclared mappings, at the serving commit, and audits once', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	declareExampleNeed(sqlite, 'beta')
	for (const key of ['example', 'removed']) {
		sqlite
			.prepare(
				`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at)
				 VALUES (?, ?, ?, ?, 'org', ?, ?, ?)`,
			)
			.run(
				`map-${key}`,
				src,
				pkgB,
				key,
				JSON.stringify([credentialId]),
				now,
				now,
			)
	}
	const auditDb = createAuditTestDb()
	const env = { ...testEnv(db), AUDIT_DB: auditDb }
	const publishedCommit = 'commit-1'
	kvValues.set(
		buildPublishedSourceManifestSnapshotKvKey({
			sourceId: 'src-beta',
			publishedCommit,
		}),
		JSON.stringify({
			version: 1,
			sourceId: 'src-beta',
			publishedCommit,
			manifestContent: JSON.stringify({
				name: '@bradhave/beta',
				exports: { '.': './index.ts' },
				kody: { description: 'Example package.' },
			}),
		}),
	)
	const source = {
		id: 'src-beta',
		user_id: src,
		entity_id: pkgB,
		entity_kind: 'package',
	}
	const readMappings = () =>
		sqlite
			.prepare('SELECT need_key FROM credential_mappings ORDER BY need_key')
			.all()
	expect(
		await prunePublishedCredentialMappings({
			env,
			ownerId: src,
			packageId: pkgB,
			sourceId: source.id,
			publishedCommit,
			apply: false,
			audit: null,
		}),
	).toEqual({ stale: 1, deleted: 0, unreadable: false })
	sqlite
		.prepare(
			"UPDATE entity_sources SET serving_commit = 'old-commit' WHERE id = ?",
		)
		.run(source.id)
	await pruneCredentialMappingsAfterPublish({
		env,
		source,
		publishedCommit,
		actorUserId: 'person-brad',
	})
	expect(readMappings()).toEqual([
		{ need_key: 'example' },
		{ need_key: 'removed' },
	])
	sqlite
		.prepare('UPDATE entity_sources SET serving_commit = ? WHERE id = ?')
		.run(publishedCommit, source.id)
	for (let attempt = 0; attempt < 2; attempt += 1)
		await pruneCredentialMappingsAfterPublish({
			env,
			source,
			publishedCommit,
			actorUserId: 'person-brad',
		})
	expect(readMappings()).toEqual([{ need_key: 'example' }])
	const audit = await auditDb
		.prepare('SELECT action, actor_user_id FROM org_audit_events')
		.all()
	expect(audit.results).toEqual([
		{ action: 'credential.mapping.pruned', actor_user_id: 'person-brad' },
	])
})

test('an older stored closure does not hide a live webhook mapping from transfer or pruning', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const artifact = { sourceId: 'src-beta', publishedCommit: 'commit-1' }
	kvValues.set(
		buildPublishedSourceSnapshotKvKey(artifact),
		JSON.stringify({
			version: 1,
			...artifact,
			manifestPath: 'package.json',
			sourceRoot: '',
			files: {
				'package.json': JSON.stringify({
					name: '@bradhave/beta',
					exports: { '.': './index.ts', './hook': './hook.ts' },
					kody: {
						description: 'Example package.',
						webhooks: [
							{
								name: 'hook',
								export: './hook',
								verification: {
									type: 'hmac-sha256',
									header: 'x-signature',
									secretName: 'example',
									encoding: 'hex',
								},
							},
						],
					},
				}),
			},
		}),
	)
	sqlite
		.prepare(
			`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at)
		 VALUES ('map-hook', ?, ?, 'example', 'org', ?, ?, ?)`,
		)
		.run(src, pkgB, JSON.stringify([credentialId]), now, now)
	expect(
		(
			await transfer({
				db,
				from: src,
				to: dst,
				mode: 'dry-run',
				credentialIds: [credentialId],
			})
		).refusals.map((finding) => finding.code),
	).toContain('credential_used_in_source')
	expect(
		await prunePublishedCredentialMappings({
			env: testEnv(db),
			ownerId: src,
			packageId: pkgB,
			...artifact,
			apply: false,
			audit: null,
		}),
	).toEqual({ stale: 0, deleted: 0, unreadable: false })
	kvValues.delete(buildPublishedSourceSnapshotKvKey(artifact))
	expect(
		await prunePublishedCredentialMappings({
			env: testEnv(db),
			ownerId: src,
			packageId: pkgB,
			...artifact,
			apply: false,
			audit: null,
		}),
	).toEqual({ stale: 0, deleted: 0, unreadable: true })
})

test('stale mapping cleanup preserves an unreadable importer and returns the next page', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const putManifest = (kodyId: string, imports?: string) => {
		const identity = { sourceId: `src-${kodyId}`, publishedCommit: 'commit-1' }
		const manifestContent = JSON.stringify({
			name: `@bradhave/${kodyId}`,
			exports: { '.': './index.ts' },
			kody: { description: 'Example package.' },
		})
		if (imports) {
			kvValues.delete(buildPublishedCredentialNeedsKvKey(identity))
			kvValues.set(
				buildPublishedSourceSnapshotKvKey(identity),
				JSON.stringify({
					version: 1,
					...identity,
					manifestPath: 'package.json',
					sourceRoot: '',
					files: { 'package.json': manifestContent, 'index.ts': imports },
				}),
			)
		} else {
			kvValues.set(
				buildPublishedSourceManifestSnapshotKvKey(identity),
				JSON.stringify({
					version: 1,
					...identity,
					manifestContent,
				}),
			)
		}
	}
	putManifest('beta', "export { default } from 'kody:@bradhave/gamma'")
	kvValues.delete(
		buildPublishedCredentialNeedsKvKey({
			sourceId: 'src-gamma',
			publishedCommit: 'commit-1',
		}),
	)
	const map =
		sqlite.prepare(`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at)
		VALUES (?, ?, ?, 'removed', 'org', ?, ?, ?)`)
	map.run('map-beta', src, pkgB, JSON.stringify([credentialId]), now, now)
	for (let index = 0; index < 20; index += 1) {
		const kodyId = `cleanup-${index}`
		const id = addPackage(sqlite, kodyId, 'export default () => 1')
		sqlite
			.prepare('UPDATE entity_sources SET entity_id = ? WHERE id = ?')
			.run(id, `src-${kodyId}`)
		putManifest(kodyId)
		map.run(`map-${kodyId}`, src, id, JSON.stringify([credentialId]), now, now)
	}
	const ctx = {
		env: { ...testEnv(db), AUDIT_DB: createAuditTestDb() },
		callerContext: createMcpCallerContext({
			source: { kind: 'session' },
			baseUrl: 'https://kody.test',
			user: {
				userId: personIdFromStored('person-brad'),
				username: 'fixture',
				email: 'fixture@example.test',
				displayName: 'Fixture',
				roles: ['admin'],
			},
		}),
	}
	const apply = (cursor?: string) =>
		adminStaleCredentialMappingsCleanupCapability.handler(
			{ org_id: src, apply: true, cursor },
			ctx,
		)
	const first = await apply()
	expect(first.next_cursor).not.toBeNull()
	const second = await apply(first.next_cursor!)
	expect(second.next_cursor).toBeNull()
	expect(first.packages_unreadable + second.packages_unreadable).toBe(1)
	expect(first.deleted_count + second.deleted_count).toBe(20)
	expect(sqlite.prepare('SELECT id FROM credential_mappings').all()).toEqual([
		{ id: 'map-beta' },
	])
})

test('a person-only mapping still leaves other runs auto-resolving the secret', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const need = {
		key: 'example',
		provider: 'example',
		description: '',
		multiple: false,
	}
	insertArtifact(sqlite, { kodyId: 'beta', needs: [need] })
	sqlite
		.prepare(
			`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, person_user_id, credential_ids_json, created_at, updated_at)
			 VALUES ('map-ann', ?, ?, 'example', 'mine', 'person-ann', '[]', ?, ?)`,
		)
		.run(src, pkgB, now, now)
	const usage = await scanUsage({ db, credentialIds: [credentialId] })
	expect(usage.source_users).toEqual([
		{ credential: 'API_KEY', kind: 'code', subject: '@bradhave/beta' },
	])
})

test('a package Key shadows the org secret only for default-scope placeholders while live', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	sqlite
		.prepare(
			`INSERT INTO secret_buckets (id, user_id, scope, binding_key) VALUES ('bucket-pkg-b', ?, 'package', ?)`,
		)
		.run(src, pkgB)
	sqlite
		.prepare(
			`INSERT INTO secret_entries (bucket_id, name, encrypted_value) VALUES ('bucket-pkg-b', 'API_KEY', ?)`,
		)
		.run(
			await encryptSecretValue(
				cryptoEnv,
				'pkg-b-value',
				userSecretContext(src),
			),
		)
	const users = async () =>
		(await scanUsage({ db, credentialIds: [credentialId] })).source_users.map(
			(user) => user.subject,
		)
	insertArtifact(sqlite, { kodyId: 'beta', code: `'{{secret:API_KEY}}'` })
	expect(await users()).toEqual([])
	insertArtifact(sqlite, {
		kodyId: 'beta',
		code: `'{{secret:API_KEY|scope=user}}'`,
	})
	expect(await users()).toEqual(['@bradhave/beta'])
	insertArtifact(sqlite, { kodyId: 'beta', code: `'{{secret:API_KEY}}'` })
	sqlite
		.prepare(
			`UPDATE secret_buckets SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = 'bucket-pkg-b'`,
		)
		.run()
	expect(await users()).toEqual(['@bradhave/beta'])
})

type StepConfig = { retries?: { limit: number } }
/** Runs steps like Workflows: JSON round-trip outputs, bounded retries. */
function fakeStep(
	hooks: {
		before?: (name: string, attempt: number) => void | Promise<void>
	} = {},
) {
	const names: Array<string> = []
	const outputs: Array<string> = []
	const step = {
		do: async (
			name: string,
			configOrFn: StepConfig | (() => Promise<unknown>),
			maybeFn?: () => Promise<unknown>,
		) => {
			const config = typeof configOrFn === 'function' ? {} : configOrFn
			const fn = typeof configOrFn === 'function' ? configOrFn : maybeFn!
			const attempts = (config.retries?.limit ?? 0) + 1
			for (let attempt = 1; ; attempt += 1) {
				names.push(name)
				try {
					await hooks.before?.(name, attempt)
					const output = JSON.stringify((await fn()) ?? null)
					outputs.push(output)
					return JSON.parse(output)
				} catch (error) {
					if (attempt >= attempts) throw error
				}
			}
		},
	}
	return { names, outputs, step: step as never }
}

function workflowTransfer(db: D1Database, nowMs?: () => number) {
	return (async (input: {
		fromOrgId: string
		toOrgId: string
		packageIds: Array<string>
		credentialIds?: Array<string>
		mode: 'dry-run' | 'apply'
		expectedFingerprint?: string
		applyGate?: () => Promise<Array<never>>
		transferId?: string
	}) =>
		await runOrgResourceTransfer({
			db,
			effects: createEffects({ db, calls: [], backups: [] }),
			actorUserId: 'person-brad',
			fromOrgId: input.fromOrgId,
			toOrgId: input.toOrgId,
			mode: input.mode,
			skipOrphans: false,
			expectedFingerprint: input.expectedFingerprint,
			scope: {
				...packageTransferScope({
					env: testEnv(db),
					baseUrl: 'https://kody.test',
					packageIds: input.packageIds,
					credentialIds: input.credentialIds,
					transferId: input.transferId ?? `transfer-${crypto.randomUUID()}`,
					nowMs,
					applyGate: input.applyGate,
				}),
				freezeStorage: undefined,
			},
		})) as never
}

async function startWorkflow(input: {
	db: D1Database
	credentialId: string
	expectedFingerprint: string
	step: ReturnType<typeof fakeStep>['step']
	nowMs?: () => number
	transfer?: never
	instanceId?: string
	env?: Env
}) {
	return await runOrgTransferApply({
		env: input.env ?? testEnv(input.db),
		instanceId: input.instanceId ?? 'org-transfer-test',
		payload: {
			actor: { userId: 'person-brad', username: 'bradhave' },
			baseUrl: 'https://kody.test',
			fromOrgId: src,
			toOrgId: dst,
			packageIds: [],
			credentialIds: [input.credentialId],
			expectedFingerprint: input.expectedFingerprint,
		},
		step: input.step,
		nowMs: input.nowMs,
		transfer: input.transfer ?? workflowTransfer(input.db, input.nowMs),
	})
}

function addPackage(sqlite: DatabaseSync, kodyId: string, code: string) {
	const id = crypto.randomUUID()
	sqlite
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			 VALUES (?, ?, ?, ?, 'desc', ?)`,
		)
		.run(id, src, `@bradhave/${kodyId}`, kodyId, `src-${kodyId}`)
	sqlite
		.prepare(
			`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, created_at, updated_at)
			 VALUES (?, ?, 'package', ?, ?, 'commit-1', ?, ?)`,
		)
		.run(`src-${kodyId}`, src, kodyId, `repo-${kodyId}`, now, now)
	insertArtifact(sqlite, { kodyId, code, dependencies: [] })
	return id
}

test('the apply workflow scans a cold kentcdodds-sized org in durable pages past the old 40s cap, then moves', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const staying = seedLargeOrg(sqlite, 240)
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	cacheValues.clear()
	msPerRead = 150
	const { names, outputs, step } = fakeStep()
	const result = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		step,
		nowMs: slowClock,
	})
	expect(result.refusals).toEqual([])
	expect(result.outcome).toBe('applied')
	expect(result.applied).toBe(true)
	expect(result.scan.scanned).toBe(staying)
	expect(result.scan.pages).toBeGreaterThan(1)
	expect(result.scan.rechecked).toBe(0)
	expect(clockMs).toBeGreaterThan(credentialTransferApplyScanBudgetMs)
	expect(names[0]).toBe('plan')
	expect(names.at(-1)).toBe('apply')
	expect(names.filter((name) => name.startsWith('scan page '))).toHaveLength(
		result.scan.pages,
	)
	expect(result.scan.pages).toBeLessThan(orgTransferApplyMaxScanPages)
	// Step outputs are what Workflows persists: ids, cursors, digests only.
	const persisted = outputs.join('\n')
	for (const value of Object.values(plaintexts)) {
		expect(persisted).not.toContain(value)
	}
	expectNoSecretMaterial(`${persisted}\n${JSON.stringify(result)}`, sqlite)
	expect(Math.max(...outputs.map((output) => output.length))).toBeLessThan(
		1024 * 1024,
	)
})

/** Shaped like @kentcdodds/kody-factory: one package serving 313 bundles. */
function addFactorySizedPackage(sqlite: DatabaseSync, bundles = 313) {
	const kodyId = 'factory'
	const id = 'ce2cd200-866b-4b89-809c-92eb0ee7f7b0'
	sqlite
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			 VALUES (?, ?, ?, ?, 'desc', ?)`,
		)
		.run(id, src, `@bradhave/${kodyId}`, kodyId, `src-${kodyId}`)
	sqlite
		.prepare(
			`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, created_at, updated_at)
			 VALUES (?, ?, 'package', ?, ?, 'commit-1', ?, ?)`,
		)
		.run(`src-${kodyId}`, src, kodyId, `repo-${kodyId}`, now, now)
	insertArtifact(sqlite, { kodyId })
	const insert = sqlite.prepare(
		`INSERT INTO published_bundle_artifacts (
			id, user_id, source_id, published_commit, artifact_kind, entry_point,
			kv_key, dependencies_json, created_at, updated_at
		) VALUES (?, ?, ?, 'commit-1', 'module', ?, ?, '[]', ?, ?)`,
	)
	for (let index = 1; index < bundles; index += 1) {
		const kvKey = `kv-${kodyId}-${index}`
		insert.run(
			`artifact-${kodyId}-${index}`,
			src,
			`src-${kodyId}`,
			`src/exports/e${index}.ts`,
			kvKey,
			now,
			now,
		)
		kvValues.set(kvKey, `export const e${index} = () => '{{secret:OTHER_KEY}}'`)
	}
	return id
}

test('the apply workflow scans past one package too large for a page, with or without the scan cache', async () => {
	for (const cache of [true, false]) {
		const { sqlite, db, credentialId } = await seedCredential()
		const staying = seedLargeOrg(sqlite, 60) + 1
		const factory = addFactorySizedPackage(sqlite)
		const env = {
			...testEnv(db),
			...(cache ? {} : { CREDENTIAL_USE_CACHE_KV: undefined }),
		} as Env
		const planned = await transfer({
			db,
			from: src,
			to: dst,
			credentialIds: [credentialId],
			mode: 'dry-run',
		})
		expect(planned.refusals).toEqual([])
		// Cold, at production read speed: the factory's bundles alone take
		// longer than a page's time budget.
		cacheValues.clear()
		clockMs = 0
		msPerRead = 150
		expect(313 * msPerRead).toBeGreaterThan(
			packageTransferCredentialUseBudget.budgetMs,
		)
		const { outputs, step } = fakeStep()
		const result = await startWorkflow({
			db,
			credentialId,
			expectedFingerprint: planned.fingerprint,
			step,
			nowMs: slowClock,
			env,
		})
		expect(result.refusals).toEqual([])
		expect(result.outcome).toBe('applied')
		expect(result.scan.scanned).toBe(staying)
		expect(outputs.join('\n')).toContain(factory)
		msPerRead = 0
	}
})

test('dry run pages move past a package too large for a page, and one past any read cap is unknown by name', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const staying = seedLargeOrg(sqlite, 60) + 1
	const factory = addFactorySizedPackage(sqlite)
	msPerRead = 150
	let cursor: string | null = null
	let scanned = 0
	do {
		const page: Awaited<ReturnType<typeof scanUsage>> = await scanUsage({
			db,
			credentialIds: [credentialId],
			cursor,
			nowMs: slowClock,
		})
		expect(page.next_cursor).not.toBe(cursor)
		expect(page.unknown).toEqual([])
		scanned += page.scanned
		cursor = page.next_cursor
	} while (cursor !== null)
	expect(scanned).toBe(staying)

	// Past its own read cap the package is unknown, naming why, and the
	// cursor still moves on instead of stalling on it.
	cacheValues.clear()
	const short = await scanUsage({
		db,
		credentialIds: [credentialId],
		cursor: factory,
		budget: { concurrency: 8, maxReads: 3_000, budgetMs: 25_000 },
		nowMs: slowClock,
	})
	expect(short.next_cursor).toBe(factory)
	expect(short.unknown).toEqual([])
	expect(short.stopped_at?.package_id).toBe(factory)

	cacheValues.clear()
	const capped = await scanUsage({
		db,
		credentialIds: [credentialId],
		cursor: factory,
		budget: { concurrency: 1, maxReads: 100, budgetMs: 25_000 },
		nowMs: slowClock,
	})
	expect(capped.next_cursor).not.toBe(factory)
	expect(capped.stopped_at?.package_id).not.toBe(factory)
	const unknown = capped.unknown.find(
		(entry) => entry.package === '@bradhave/factory',
	)
	expect(unknown?.reason).toMatch(/too large to scan: read \d+ of 313 bundles/)
	const finding = credentialUseUnknownFinding(capped.unknown, 'bradhave')
	expect(finding.message).toContain('@bradhave/factory: too large to scan')
})

test('a scan page that makes no progress names the package and cursor and says not to retry', async () => {
	const cursor = 'ce2cd200-866b-4b89-809c-92eb0ee7f7b0'
	let pages = 0
	const result = await driveCredentialSourceUsageScan({
		from: { slug: 'bradhave' },
		runPage: async (from) => {
			pages += 1
			return {
				next_cursor: cursor,
				scanned: from === null ? 190 : 0,
				blockers: [],
				unknown: [],
				digests: [],
				cached: 0,
				cache_bound: false,
				stopped_at: {
					package_id: cursor,
					package: '@bradhave/factory',
					reason: 'bundle not read (scan budget)',
				},
			}
		},
	})
	expect(pages).toBe(2)
	expect(result.progress).toMatchObject({ pages: 2, scanned: 190 })
	const [stalled] = result.refusals
	expect(stalled?.code).toBe('credential_use_unscanned')
	expect(stalled?.subject).toBe(`@bradhave/factory @ ${cursor}`)
	expect(stalled?.message).toContain(`@bradhave/factory (${cursor})`)
	expect(stalled?.message).toContain(`at cursor ${cursor}`)
	expect(stalled?.message).toContain('bundle not read (scan budget)')
	expect(stalled?.message).toContain('scan cache not bound')
	expect(stalled?.message).toContain('report this package and cursor')
	expect(stalled?.message).not.toMatch(/apply again/i)
})

test('the apply workflow uses cached pages as an accelerator and rechecks only packages that changed', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	seedLargeOrg(sqlite, 60)
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	let cursor: string | null = null
	do {
		const page: Awaited<ReturnType<typeof scanUsage>> = await scanUsage({
			db,
			credentialIds: [credentialId],
			cursor,
		})
		cursor = page.next_cursor
	} while (cursor !== null)
	kvGets.length = 0
	let scanReads = 0
	const changed = sqlite
		.prepare(`SELECT id FROM saved_packages WHERE kody_id = 'bulk-5'`)
		.get() as { id: string }
	const { step } = fakeStep({
		before: (name) => {
			if (name !== 'apply') return
			scanReads = kvGets.length
			sqlite
				.prepare(
					`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at)
					 VALUES ('map-bulk-5', ?, ?, 'other', 'org', '["some-other-credential"]', ?, ?)`,
				)
				.run(src, changed.id, now, now)
		},
	})
	const result = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		step,
	})
	expect(result.refusals).toEqual([])
	expect(result.applied).toBe(true)
	expect(scanReads).toBe(0)
	expect(result.scan.rechecked).toBe(1)
})

test('the apply workflow refuses when a staying package starts using the secret during the scan', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	seedLargeOrg(sqlite, 20)
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	const { step } = fakeStep({
		before: (name) => {
			if (name === 'apply') {
				addPackage(
					sqlite,
					'late-user',
					`export const run = () => fetch('https://api.example.com', { headers: { authorization: '{{secret:API_KEY}}' } })`,
				)
			}
		},
	})
	const result = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		step,
	})
	expect(result.applied).toBe(false)
	expect(result.outcome).toBe('refused')
	expect(result.scan.rechecked).toBe(24)
	expect(result.refusals.map((finding) => finding.code)).toContain(
		'credential_used_in_source',
	)
})

test('the apply workflow refuses on use, unknown use, or drift without reaching the move', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})

	const drift = fakeStep()
	const drifted = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: 'not-the-fingerprint',
		step: drift.step,
	})
	expect(drifted.refusals.map((finding) => finding.code)).toEqual([
		'plan_drifted',
	])
	expect(drift.names).toEqual(['plan'])

	kvValues.delete(
		buildPublishedCredentialNeedsKvKey({
			sourceId: 'src-beta',
			publishedCommit: 'commit-1',
		}),
	)
	const unknown = fakeStep()
	const unknownResult = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		step: unknown.step,
	})
	expect(unknownResult.applied).toBe(false)
	expect(unknownResult.refusals.map((finding) => finding.code)).toContain(
		'credential_use_unknown',
	)
	expect(unknown.names).not.toContain('apply')

	addPackage(
		sqlite,
		'user',
		`export const run = () => fetch('https://api.example.com', { headers: { authorization: '{{secret:API_KEY}}' } })`,
	)
	const used = fakeStep()
	const usedResult = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		step: used.step,
	})
	expect(usedResult.refusals.map((finding) => finding.code)).toContain(
		'credential_used_in_source',
	)
	expect(used.names).not.toContain('apply')
})

test('apply workflow steps retry transient failures a bounded number of times and never re-run on their own', async () => {
	const { db, credentialId } = await seedCredential()
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	const flaky = fakeStep({
		before: (name, attempt) => {
			if (name === 'scan page 1' && attempt === 1) {
				throw new Error('D1_ERROR: transient')
			}
		},
	})
	const recovered = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		step: flaky.step,
	})
	expect(recovered.applied).toBe(true)
	expect(flaky.names.filter((name) => name === 'scan page 1')).toHaveLength(2)

	// The move back fails hard: its step does not retry, and nothing moved.
	const reverse = await transfer({
		db,
		from: dst,
		to: src,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	const broken = fakeStep({
		before: (name) => {
			if (name === 'scan page 1') throw new Error('D1_ERROR: down')
		},
	})
	await expect(
		runOrgTransferApply({
			env: testEnv(db),
			instanceId: 'org-transfer-reverse',
			payload: {
				actor: { userId: 'person-brad', username: 'bradhave' },
				baseUrl: 'https://kody.test',
				fromOrgId: dst,
				toOrgId: src,
				packageIds: [],
				credentialIds: [credentialId],
				expectedFingerprint: reverse.fingerprint,
			},
			step: broken.step,
			transfer: workflowTransfer(db),
		}),
	).rejects.toThrow('D1_ERROR: down')
	expect(broken.names.filter((name) => name === 'scan page 1')).toHaveLength(4)
	expect(broken.names).not.toContain('apply')
	const owner = await db
		.prepare(
			`SELECT b.user_id FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id WHERE e.id = ?`,
		)
		.bind(credentialId)
		.first<{ user_id: string }>()
	expect(owner?.user_id).toBe(dst)
})

test('a replayed apply step after the commit reports applied instead of drift', async () => {
	const { db, credentialId } = await seedCredential()
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	const step = {
		do: async (name: string, _config: unknown, fn: () => Promise<unknown>) => {
			const first = JSON.parse(JSON.stringify(await fn()))
			return name === 'apply' ? JSON.parse(JSON.stringify(await fn())) : first
		},
	}
	const result = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		step: step as never,
	})
	expect(result.refusals).toEqual([])
	expect(result.outcome).toBe('applied')
})

test('a committed move by another transfer is not this instance applying', async () => {
	const { db, credentialId } = await seedCredential()
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	const first = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		step: fakeStep().step,
		instanceId: 'org-transfer-first',
	})
	expect(first.outcome).toBe('applied')
	const second = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		step: fakeStep().step,
		instanceId: 'org-transfer-second',
	})
	expect(second.applied).toBe(false)
	expect(second.outcome).toBe('refused')
})

test('apply refuses when the actor lost ownership after the workflow started', async () => {
	const { db, credentialId } = await seedCredential()
	const planned = await transfer({
		db,
		from: src,
		to: dst,
		credentialIds: [credentialId],
		mode: 'dry-run',
	})
	const step = fakeStep({
		before: async (name) => {
			if (name !== 'apply') return
			await db
				.prepare(
					`UPDATE org_memberships SET role = 'member' WHERE org_id = ? AND user_id = 'person-brad'`,
				)
				.bind(src)
				.run()
		},
	})
	const result = await startWorkflow({
		db,
		credentialId,
		expectedFingerprint: planned.fingerprint,
		step: step.step,
	})
	expect(result.applied).toBe(false)
	expect(result.refusals.map((finding) => finding.code)).toEqual([
		'actor_not_authorized',
	])
	const owner = await db
		.prepare(
			`SELECT b.user_id FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id WHERE e.id = ?`,
		)
		.bind(credentialId)
		.first<{ user_id: string }>()
	expect(owner?.user_id).toBe(src)
})

test('concurrent package scans deduplicate in-flight bundle KV reads', async () => {
	const { sqlite, db, credentialId } = await seedCredential()
	insertArtifact(sqlite, {
		kodyId: 'alpha',
		code: `export default () => kody.credentialGet('example')`,
		dependencies: [gammaDependency],
	})
	insertArtifact(sqlite, {
		kodyId: 'beta',
		code: `export default () => 1`,
		dependencies: [gammaDependency],
	})
	insertArtifact(sqlite, {
		kodyId: 'gamma',
		code: `export default () => kody.credentialGet('example')`,
	})
	// Force both alpha and beta to read the shared gamma bundle concurrently with an async delay.
	const slowGets: Array<string> = []
	const slowKv = {
		get: async (key: string, type?: string) => {
			slowGets.push(key)
			await new Promise((resolve) => setTimeout(resolve, 15))
			const value = kvValues.get(key) ?? null
			if (value !== null && type === 'stream') return new Blob([value]).stream()
			return value !== null && type === 'json' ? JSON.parse(value) : value
		},
	} as unknown as KVNamespace
	const scan = await scanCredentialSourceUsage({
		env: { ...testEnv(db), BUNDLE_ARTIFACTS_KV: slowKv },
		from: { id: src, slug: 'bradhave' },
		credentialIds: new Set([credentialId]),
		packageIds: new Set(),
		cursor: null,
	})
	expect(scan.unknown).toEqual([])
	expect(slowGets.filter((key) => key === 'kv-gamma')).toHaveLength(1)
})
