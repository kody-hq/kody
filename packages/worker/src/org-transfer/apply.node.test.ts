import { buildPackageJobId } from '@kody-internal/shared/jobs/package-job-id.ts'
import type { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, test, vi } from 'vitest'
import {
	decryptSecretValue,
	decryptUserOauthAccessToken,
	decryptUserOauthClientSecret,
	decryptUserOauthRefreshToken,
	decryptWebhookHmacSecret,
	decryptWebhookUrlSecret,
	encryptSecretValue,
	userIntegrationCredentialContext,
	userOauthAppCredentialContext,
	userSecretContext,
	userWebhookHmacSecretContext,
	userWebhookUrlSecretContext,
} from '#worker/secrets/crypto.ts'
import {
	readVaultItemConfig,
	vaultItemRefContext,
} from '#worker/secrets/vault-item-config.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { loadPackageAppRunsAs } from '#worker/package-runtime/package-app-authority.ts'
import {
	loadPackageAppProfileGrantNeeds,
	recordPackageAppProfileGrantNeeds,
} from '#worker/package-runtime/package-app-profile.ts'
import { applyApprovedPackageAppProfileGrants } from '#worker/package-runtime/package-app-profile-publish.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { addPackage } from '#worker/test-support/credential-transfer.ts'
import { buildLengthSafeVectorId } from '#worker/vectorize/vector-ids.ts'
import { runOrgResourceTransfer } from './apply.ts'
import { sweepOrgTransferStaging } from './staging-janitor.ts'
import { runOrgTransferPostCommit } from './post-commit.ts'
import { orgTransferMemoriesStayNote } from './report.ts'
import type { OrgTransferStorageManifest } from './stage-storage.ts'
import {
	commitOrgTransferStagingStatements,
	markOrgTransferStagingVerified,
	startOrgTransferStaging,
} from './staging-journal.ts'
import {
	copyOwnerStorage,
	isOwnerStorageEmpty,
	OrgTransferStorageNotEmptyError,
} from './storage-copy.ts'

import {
	type Calls,
	createEffects,
	dst,
	dumpOwnedRows,
	env,
	expectNoSecretMaterial,
	goneOrphanPkg,
	insertEnablement,
	now,
	packageJob,
	pkgA,
	pkgB,
	pkgC,
	plaintexts,
	seed,
	src,
} from '#worker/test-support/org-transfer.ts'

const jobsMock = vi.hoisted(() => ({ jobs: [] as Array<unknown> }))

const memoryVectorMock = vi.hoisted(() => ({
	deleteMemoryVector: vi.fn(async () => {}),
	upsertMemoryVector: vi.fn(async () => {}),
}))

vi.mock('#mcp/memory/memory-vectorize.ts', () => ({
	memoryVectorId: (memoryId: string) => `memory_${memoryId}`,
	deleteMemoryVector: memoryVectorMock.deleteMemoryVector,
	upsertMemoryVector: memoryVectorMock.upsertMemoryVector,
}))

vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({
		listJobsForUser: async () => jobsMock.jobs,
	}),
}))

const hubMock = vi.hoisted(() => ({
	serverIds: {} as Record<string, Array<string>>,
}))

vi.mock('#worker/mcp-client/hub-transfer.ts', () => ({
	mcpClientHubTransferStub: ({ userId }: { userId: string }) => ({
		listServerIdsForTransfer: async () => hubMock.serverIds[userId] ?? [],
	}),
}))

beforeEach(() => {
	jobsMock.jobs = []
	hubMock.serverIds = { [src]: ['server-1'] }
	memoryVectorMock.deleteMemoryVector.mockClear()
	memoryVectorMock.upsertMemoryVector.mockClear()
})

test('dry-run reports the plan as counts and names and writes nothing', async () => {
	const { sqlite, db } = await seed()
	sqlite
		.prepare(`
		INSERT INTO package_app_custom_hostnames
			(id, hostname, binding_kind, package_id, org_id, created_at, updated_at)
		VALUES ('app', 'app.example.test', 'app', ?, NULL, ?, ?),
		       ('org', 'org.example.test', 'org', NULL, ?, ?, ?)
	`)
		.run(pkgA, now, now, src, now, now)
	jobsMock.jobs = [packageJob(pkgA, 'nightly', 'src-alpha')]
	insertEnablement(sqlite, { id: 'enablement-1', enabler: 'person-brad' })
	const calls: Calls = []
	const before = dumpOwnedRows(sqlite)
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls, backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'dry-run',
		skipOrphans: false,
	})
	expect(dumpOwnedRows(sqlite)).toEqual(before)
	expect(calls).toEqual([])
	expect(result.outcome).toBe('planned')
	expect(result.summary.counts.package_app_custom_hostnames).toBe(1)
	expect(result.applied).toBe(false)
	expect(result.failure).toBeNull()
	expect(result.backupKey).toBeNull()
	expect(result.fingerprint).toMatch(/^[0-9a-f]{64}$/)
	expect(result.refusals.map((finding) => finding.code)).toEqual([
		'orphans_present',
	])
	expect(result.summary.packages.map((pkg) => pkg.to_name).sort()).toEqual([
		'@haveman/alpha',
		'@haveman/beta',
		'@haveman/gamma',
	])
	expect(result.summary.secrets).toEqual(
		expect.arrayContaining([
			{ scope: 'user', binding: '', name: 'API_KEY' },
			{ scope: 'package', binding: 'alpha', name: 'PKG_TOKEN' },
		]),
	)
	expect(result.summary.integrations).toEqual(['github'])
	expect(result.summary.oauth_apps).toEqual(['myapp'])
	expect(result.summary.mcp_servers).toEqual([
		{ id: 'server-1', name: 'linear' },
	])
	expect(result.summary.webhooks).toEqual([
		{
			package: 'alpha',
			name: 'ping',
			url_changed: true,
			old_path_prefix: '/@bradhave/webhooks/alpha/ping/',
			new_path_prefix: '/@haveman/webhooks/alpha/ping/',
			manage_path: '/@haveman/-/webhooks',
		},
	])
	expect(result.summary.enablements).toEqual([
		{
			package: 'alpha',
			trigger_kind: 'webhook',
			trigger_name: 'ping',
			state: 'on',
			enabler_user_id: 'person-brad',
			enabler_is_target_member: true,
		},
	])
	expect(result.summary.jobs).toEqual([
		{
			id: buildPackageJobId(pkgA, 'nightly'),
			name: 'nightly',
			package: 'alpha',
			schedule: 'Runs on cron "0 3 * * *" in UTC',
		},
	])
	expect(result.summary.storages).toEqual([
		{ storage_id: `package:${pkgA}`, kind: 'package' },
		{ storage_id: `package:${pkgB}`, kind: 'package' },
		{ storage_id: `package:${pkgC}`, kind: 'package' },
		{
			storage_id: `job:${buildPackageJobId(pkgA, 'nightly')}`,
			kind: 'job',
		},
	])
	expect(result.summary.orphans).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ table: 'entity_sources', key: 'src-orphan' }),
			expect.objectContaining({
				table: 'webhook_endpoints',
				key: 'hook-orphan',
			}),
		]),
	)
	expect(result.summary.clashes).toEqual([])
	expect(result.summary.kept).toEqual({
		memories: { count: 1, note: orgTransferMemoriesStayNote },
	})
	expect(result.summary.counts).not.toHaveProperty('mcp_memories')
	expect(result.summary.orphans.map((orphan) => orphan.table)).not.toContain(
		'mcp_memory_conversation_suppressions',
	)
	expectNoSecretMaterial(JSON.stringify(result), sqlite)
})

test('apply refuses clashes in the target and touches nothing', async () => {
	const { sqlite, db } = await seed()
	sqlite
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			 VALUES ('target-pkg', ?, '@haveman/alpha', 'alpha', 'desc', 'src-target')`,
		)
		.run(dst)
	sqlite
		.prepare(
			`INSERT INTO secret_buckets (id, user_id, scope, binding_key) VALUES ('target-user', ?, 'user', '')`,
		)
		.run(dst)
	sqlite
		.prepare(
			`INSERT INTO secret_entries (bucket_id, name, encrypted_value) VALUES ('target-user', 'API_KEY', 'x')`,
		)
		.run()
	const calls: Calls = []
	const before = dumpOwnedRows(sqlite)
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls, backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})
	expect(result.outcome).toBe('refused')
	expect(result.applied).toBe(false)
	expect(result.backupKey).toBeNull()
	expect(result.refusals).toEqual([
		{
			code: 'target_row_exists',
			message: 'saved_packages: @haveman/alpha already exists in @haveman',
			table: 'saved_packages',
			subject: '@haveman/alpha',
		},
		{
			code: 'target_row_exists',
			message: 'saved_packages: alpha already exists in @haveman',
			table: 'saved_packages',
			subject: 'alpha',
		},
		{
			code: 'target_entry_exists',
			message: 'secret_entries: user API_KEY already exists in @haveman',
			table: 'secret_entries',
			subject: 'user API_KEY',
		},
	])
	expect(result.refusals).toEqual(result.summary.clashes)
	expect(calls.filter((call) => !call.startsWith('lease:'))).toEqual([])
	expect(dumpOwnedRows(sqlite)).toEqual(before)
})

test('apply refuses orphans unless skipOrphans', async () => {
	const { sqlite, db } = await seed()
	const before = dumpOwnedRows(sqlite)
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: false,
	})
	expect(result.outcome).toBe('refused')
	expect(result.refusals).toEqual([
		{
			code: 'orphans_present',
			message: expect.stringMatching(
				/orphaned row\(s\) found; pass skipOrphans/,
			),
		},
	])
	expect(dumpOwnedRows(sqlite)).toEqual(before)
})

test('apply moves everything, re-seals credentials, and cleans up orphans', async () => {
	const { sqlite, db } = await seed()
	const vaultRef = 'i/test-item/password'
	const bindingId = 'test-binding'
	const encryptedRef = await encryptSecretValue(
		env,
		vaultRef,
		vaultItemRefContext(src, bindingId),
	)
	sqlite
		.prepare("UPDATE secret_entries SET config_json = ? WHERE name = 'API_KEY'")
		.run(
			JSON.stringify({
				kind: 'vault-item',
				bindingId,
				providerId: '@test/vault',
				encryptedRef,
			}),
		)
	sqlite
		.prepare(
			`INSERT INTO user_repos (id, user_id, name, created_at, updated_at)
			 VALUES ('repo-notes', ?, 'notes', ?, ?)`,
		)
		.run(src, now, now)
	sqlite
		.prepare(
			`INSERT INTO follows (
				id, follower_org_id, creator_user_id, target_kind, target_owner_id,
				target_id, target_name, status, created_at, updated_at
			) VALUES
				('follow-pkg', 'org-follower', 'person-1', 'package', ?, ?, '@bradhave/alpha', 'active', ?, ?),
				('follow-repo', 'org-follower', 'person-1', 'repo', ?, 'repo-notes', '@bradhave/notes', 'active', ?, ?),
				('follow-kept', 'org-follower', 'person-1', 'package', 'org-other', 'pkg-other', '@other/keep', 'active', ?, ?)`,
		)
		.run(src, pkgA, now, now, src, now, now, now, now)
	const calls: Calls = []
	const backups: Array<string> = []
	const logged: Array<string> = []
	const record = (...args: Array<unknown>) => {
		logged.push(args.map((arg) => String(arg)).join(' '))
	}
	const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
		(method) => vi.spyOn(console, method).mockImplementation(record),
	)
	const effects = createEffects({ db, calls, backups })
	const importMcpServer = vi.spyOn(effects, 'importMcpServer')
	const result = await runOrgResourceTransfer({
		db,
		effects,
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})
	for (const spy of spies) spy.mockRestore()

	expect(result.outcome).toBe('applied')
	expect(result.applied).toBe(true)
	expect(result.failure).toBeNull()
	expect(
		sqlite
			.prepare(
				'SELECT state, target_owner_id FROM org_transfer_staging WHERE transfer_id = ?',
			)
			.get(importMcpServer.mock.calls[0]![0].transferId),
	).toEqual({ state: 'committed', target_owner_id: dst })
	expect(result.backupKey).toMatch(
		new RegExp(`^org-resource-transfers/${src}/${dst}/`),
	)
	expect(calls).toEqual([
		`lease:${dst}`,
		`lease:${src}`,
		`backup:${result.backupKey}`,
		expect.stringMatching(
			new RegExp(
				`^copyLogo:user-oauth-app-logos/${dst}/transfer-[a-f0-9-]+\\.png$`,
			),
		),
		`copyStorage:package:${pkgA}`,
		`copyStorage:package:${pkgB}`,
		`copyStorage:package:${pkgC}`,
		'exportMcp:server-1',
		`importMcp:${dst}:server-1`,
		'deliverAudit',
		'cleanupTransfer:commit',
		`afterCommit:true:src-orphan,package:${goneOrphanPkg}`,
	])
	// Cleared and deleted by the post-commit step, never soft-deleted.
	expect(
		sqlite
			.prepare(
				`SELECT user_id, deleted_at FROM user_storage_buckets WHERE storage_id = ?`,
			)
			.get(`package:${goneOrphanPkg}`),
	).toEqual({ user_id: src, deleted_at: null })

	const packages = sqlite
		.prepare(`SELECT id, user_id, name FROM saved_packages ORDER BY name`)
		.all()
	expect(packages).toEqual([
		{ id: pkgA, user_id: dst, name: '@haveman/alpha' },
		{ id: pkgB, user_id: dst, name: '@haveman/beta' },
		{ id: pkgC, user_id: dst, name: '@haveman/gamma' },
	])
	expect(
		sqlite
			.prepare(
				`SELECT id, follower_org_id, target_owner_id, target_name
				 FROM follows ORDER BY id`,
			)
			.all(),
	).toEqual([
		{
			id: 'follow-kept',
			follower_org_id: 'org-follower',
			target_owner_id: 'org-other',
			target_name: '@other/keep',
		},
		{
			id: 'follow-pkg',
			follower_org_id: 'org-follower',
			target_owner_id: dst,
			target_name: '@haveman/alpha',
		},
		{
			id: 'follow-repo',
			follower_org_id: 'org-follower',
			target_owner_id: dst,
			target_name: '@haveman/notes',
		},
	])
	expect(
		sqlite.prepare(`SELECT id, user_id FROM entity_sources ORDER BY id`).all(),
	).toEqual([
		{ id: 'src-alpha', user_id: dst },
		{ id: 'src-beta', user_id: dst },
		{ id: 'src-gamma', user_id: dst },
		// Deleted with its artifacts by the post-commit step.
		{ id: 'src-orphan', user_id: src },
	])

	const secretRows = sqlite
		.prepare(
			`SELECT e.name, e.encrypted_value, e.config_json, b.user_id FROM secret_entries e
			 JOIN secret_buckets b ON b.id = e.bucket_id ORDER BY e.name`,
		)
		.all() as Array<{
		name: string
		encrypted_value: string
		config_json: string | null
		user_id: string
	}>
	expect(secretRows.map((row) => row.user_id)).toEqual([dst, dst])
	const vault = readVaultItemConfig(secretRows[0]!.config_json)!
	expect(vault).toMatchObject({ bindingId, providerId: '@test/vault' })
	expect(
		await decryptSecretValue(
			env,
			vault.encryptedRef,
			vaultItemRefContext(dst, bindingId),
		),
	).toBe(vaultRef)
	await expect(
		decryptSecretValue(
			env,
			vault.encryptedRef,
			vaultItemRefContext(src, bindingId),
		),
	).rejects.toThrow('Unable to decrypt secret value.')
	for (const [row, plaintext] of [
		[secretRows[0]!, plaintexts.userSecret],
		[secretRows[1]!, plaintexts.packageSecret],
	] as const) {
		expect(
			await decryptSecretValue(
				env,
				row.encrypted_value,
				userSecretContext(dst),
			),
		).toBe(plaintext)
		await expect(
			decryptSecretValue(env, row.encrypted_value, userSecretContext(src)),
		).rejects.toThrow('Unable to decrypt secret value.')
	}

	const app = sqlite.prepare(`SELECT * FROM user_oauth_apps`).get() as Record<
		string,
		string
	>
	expect(app.user_id).toBe(dst)
	expect(calls).toContain(`copyLogo:${app.logo_key}`)
	expect(
		await decryptUserOauthClientSecret(
			env,
			app.client_secret_encrypted!,
			userOauthAppCredentialContext(dst, 'myapp'),
		),
	).toBe(plaintexts.clientSecret)
	await expect(
		decryptUserOauthClientSecret(
			env,
			app.client_secret_encrypted!,
			userOauthAppCredentialContext(src, 'myapp'),
		),
	).rejects.toThrow('Unable to decrypt OAuth app client secret.')

	const integration = sqlite
		.prepare(`SELECT * FROM user_integrations`)
		.get() as Record<string, string>
	expect(integration.user_id).toBe(dst)
	expect(
		await decryptUserOauthAccessToken(
			env,
			integration.access_token_encrypted!,
			userIntegrationCredentialContext(dst, 'github'),
		),
	).toBe(plaintexts.accessToken)
	expect(
		await decryptUserOauthRefreshToken(
			env,
			integration.refresh_token_encrypted!,
			userIntegrationCredentialContext(dst, 'github'),
		),
	).toBe(plaintexts.refreshToken)
	await expect(
		decryptUserOauthAccessToken(
			env,
			integration.access_token_encrypted!,
			userIntegrationCredentialContext(src, 'github'),
		),
	).rejects.toThrow('Unable to decrypt integration access token.')

	const hook = sqlite
		.prepare(`SELECT * FROM webhook_endpoints WHERE id = 'hook-1'`)
		.get() as Record<string, string>
	expect(hook.user_id).toBe(dst)
	expect(
		await decryptWebhookUrlSecret(
			env,
			hook.url_secret_encrypted!,
			userWebhookUrlSecretContext(dst, 'hook-1'),
		),
	).toBe(plaintexts.webhookUrl)
	expect(
		await decryptWebhookHmacSecret(
			env,
			hook.hmac_secret_encrypted!,
			userWebhookHmacSecretContext(dst, 'hook-1'),
		),
	).toBe(plaintexts.webhookHmac)
	expect(
		await decryptWebhookHmacSecret(
			env,
			hook.hmac_verification_secret_encrypted!,
			userWebhookHmacSecretContext(dst, 'hook-1'),
		),
	).toBe(plaintexts.webhookVerification)
	expect(
		await decryptWebhookHmacSecret(
			env,
			hook.previous_hmac_secret_encrypted!,
			userWebhookHmacSecretContext(dst, 'hook-1'),
		),
	).toBe(plaintexts.webhookPreviousHmac)
	const orphanHook = sqlite
		.prepare(
			`SELECT user_id, deleted_at FROM webhook_endpoints WHERE id = 'hook-orphan'`,
		)
		.get() as { user_id: string; deleted_at: string | null }
	expect(orphanHook.user_id).toBe(src)
	expect(orphanHook.deleted_at).not.toBeNull()

	expect(
		sqlite.prepare(`SELECT DISTINCT user_id FROM mcp_server_settings`).all(),
	).toEqual([{ user_id: dst }])
	expect(
		sqlite.prepare(`SELECT id, user_id, deleted_at FROM mcp_memories`).all(),
	).toEqual([{ id: 'memory-1', user_id: src, deleted_at: null }])
	expect(result.summary.kept).toEqual({
		memories: { count: 1, note: orgTransferMemoriesStayNote },
	})
	expect(
		sqlite
			.prepare(`SELECT user_id FROM user_storage_buckets WHERE storage_id = ?`)
			.all(`package:${pkgA}`),
	).toEqual([{ user_id: dst }])
	expect(
		sqlite.prepare(`SELECT id, access_epoch FROM orgs ORDER BY id`).all(),
	).toEqual([
		{ id: dst, access_epoch: 1 },
		{ id: src, access_epoch: 1 },
	])
	const audit = sqlite
		.prepare(
			`SELECT org_id, payload_json FROM org_audit_outbox ORDER BY org_id`,
		)
		.all() as Array<{ org_id: string; payload_json: string }>
	expect(
		audit.map((row) => [row.org_id, JSON.parse(row.payload_json).action]),
	).toEqual([
		[dst, 'org.resources_transferred_in'],
		[src, 'org.resources_transferred_out'],
	])

	// The backup keeps the source ciphertext so restore is a row write.
	expect(backups).toHaveLength(1)
	for (const value of Object.values(plaintexts)) {
		expect(backups[0]).not.toContain(value)
	}
	expect(backups[0]).toContain('"encrypted_value"')
	expect(backups[0]).not.toContain('Prefers tea')
	expect(backups[0]).not.toContain('mcp_memories')

	expectNoSecretMaterial(JSON.stringify(result), sqlite)
	expectNoSecretMaterial(
		audit.map((row) => row.payload_json).join('\n'),
		sqlite,
	)
	expectNoSecretMaterial(logged.join('\n'), sqlite)
})

test('apply leaves personal-org memories, suppressions, and memory vectors with the owner', async () => {
	const { sqlite, db } = await seed()
	sqlite
		.prepare(
			`INSERT INTO users (
				username, email, password_hash, stable_user_id, personal_org_id,
				created_at, updated_at
			) VALUES ('brad', 'brad@example.com', 'hash', 'person-brad', ?, ?, ?)`,
		)
		.run(src, now, now)
	sqlite
		.prepare(
			`INSERT INTO mcp_memories (id, user_id, subject, summary, deleted_at)
			 VALUES ('memory-deleted', ?, 'Old', 'Gone', ?)`,
		)
		.run(src, now)
	sqlite
		.prepare(
			`INSERT INTO mcp_memory_conversation_suppressions (
				user_id, conversation_id, memory_id, expires_at
			) VALUES
				(?, 'conv-live', 'memory-1', ?),
				(?, 'conv-old', 'memory-deleted', ?)`,
		)
		.run(src, now, src, now)
	const memoryVectorId = buildLengthSafeVectorId({
		prefix: 'memory',
		rawId: 'memory-1',
	})
	const packageVectorId = buildLengthSafeVectorId({
		prefix: 'package',
		rawId: pkgA,
	})
	sqlite
		.prepare(
			`INSERT INTO vector_embed_fingerprints (
				user_id, vector_id, content_hash, updated_at
			) VALUES (?, ?, 'mem-hash', ?), (?, ?, 'pkg-hash', ?)`,
		)
		.run(src, memoryVectorId, now, src, packageVectorId, now)
	expect(await isPersonalOrg(db, src)).toBe(true)
	expect(await isPersonalOrg(db, dst)).toBe(false)

	const dryRun = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'dry-run',
		skipOrphans: true,
	})
	expect(dryRun.outcome).toBe('planned')
	expect(dryRun.summary.kept).toEqual({
		memories: { count: 1, note: orgTransferMemoriesStayNote },
	})
	expect(
		dryRun.summary.orphans.some((orphan) =>
			orphan.table.startsWith('mcp_memory'),
		),
	).toBe(false)

	const backups: Array<string> = []
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({
			db,
			calls: [],
			backups,
			overrides: {
				afterCommit: async ({ plan, cleanupOrphans }) => {
					expect(plan.moves).not.toHaveProperty('mcp_memories')
					expect(plan.moves).not.toHaveProperty(
						'mcp_memory_conversation_suppressions',
					)
					expect(
						plan.orphans.some((orphan) =>
							orphan.table.startsWith('mcp_memory'),
						),
					).toBe(false)
					expect(
						plan.derivedDeletes.vector_embed_fingerprints.map(
							(row) => row['vector_id'],
						),
					).toEqual([packageVectorId])
					return runOrgTransferPostCommit({
						env: { APP_DB: db } as Env,
						baseUrl: 'https://heykody.dev',
						plan,
						cleanupOrphans,
					})
				},
			},
		}),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})

	expect(result.outcome).toBe('applied')
	expect(result.summary.kept).toEqual({
		memories: { count: 1, note: orgTransferMemoriesStayNote },
	})
	expect(result.leftovers).not.toHaveProperty('mcp_memories')
	expect(result.leftovers).not.toHaveProperty(
		'mcp_memory_conversation_suppressions',
	)
	expect(
		result.postCommitWarnings.some((warning) =>
			`${warning.subject ?? ''} ${warning.message}`.includes('reindex memory'),
		),
	).toBe(false)
	expect(memoryVectorMock.deleteMemoryVector).not.toHaveBeenCalled()
	expect(memoryVectorMock.upsertMemoryVector).not.toHaveBeenCalled()
	expect(
		sqlite
			.prepare(`SELECT id, user_id, deleted_at FROM mcp_memories ORDER BY id`)
			.all(),
	).toEqual([
		{ id: 'memory-1', user_id: src, deleted_at: null },
		{ id: 'memory-deleted', user_id: src, deleted_at: now },
	])
	expect(
		sqlite
			.prepare(
				`SELECT user_id, conversation_id, memory_id
				 FROM mcp_memory_conversation_suppressions
				 ORDER BY conversation_id`,
			)
			.all(),
	).toEqual([
		{ user_id: src, conversation_id: 'conv-live', memory_id: 'memory-1' },
		{
			user_id: src,
			conversation_id: 'conv-old',
			memory_id: 'memory-deleted',
		},
	])
	expect(
		sqlite
			.prepare(
				`SELECT user_id, vector_id FROM vector_embed_fingerprints ORDER BY vector_id`,
			)
			.all(),
	).toEqual([{ user_id: src, vector_id: memoryVectorId }])
	expect(backups).toHaveLength(1)
	expect(backups[0]).not.toContain('Prefers tea')
	expect(backups[0]).not.toContain(memoryVectorId)
})

test('apply preflight does not export storage and sequential job copies retain one payload', async () => {
	const { db, sqlite } = await seed()
	for (let index = 0; index < 6; index++)
		addPackage(sqlite, `fixture-${index}`, 'export default 1')
	const insertArtifact = sqlite.prepare(
		`INSERT INTO published_bundle_artifacts (
			id, user_id, source_id, published_commit, artifact_kind, entry_point,
			kv_key, dependencies_json, created_at, updated_at
		) VALUES (?, ?, 'src-alpha', 'commit-1', 'module', ?, ?, '[]', ?, ?)`,
	)
	for (let index = 0; index < 460; index++)
		insertArtifact.run(
			`fixture-artifact-${index}`,
			src,
			`entry-${index}.ts`,
			`artifact-${index}`,
			now,
			now,
		)
	jobsMock.jobs = Array.from({ length: 26 }, (_, index) =>
		packageJob(pkgA, `fixture-job-${index}`, 'src-alpha'),
	)
	const probes: Array<string> = []
	const exports: Array<string> = []
	const schemas: Array<string> = []
	const imported = new Set<string>()
	let pendingBytes = 0
	let peakPendingBytes = 0
	const payloadBytes = 2 * 1024 * 1024
	const env = {
		STORAGE_RUNNER: {
			idFromName: (name: string) => name,
			get(name: string) {
				const [owner, storageId] = JSON.parse(name) as [string, string]
				const isJob = storageId.startsWith('job:')
				return {
					async isEmptyForTransfer() {
						probes.push(storageId)
						return true
					},
					async exportStorage({ maxBytes }: { maxBytes?: number }) {
						expect(owner).toBe(src)
						expect(maxBytes).toBe(payloadBytes)
						if (!isJob) return { entries: [], nextStartAfter: null }
						exports.push(storageId)
						pendingBytes += payloadBytes
						peakPendingBytes = Math.max(peakPendingBytes, pendingBytes)
						return {
							entries: [
								{ key: 'fixture', value: new Uint8Array(payloadBytes) },
							],
							nextStartAfter: null,
						}
					},
					async exportSqlSchema() {
						expect(owner).toBe(src)
						if (isJob) schemas.push(storageId)
						return []
					},
					async importStorageValues(input: {
						entries: Array<{ value: Uint8Array }>
					}) {
						expect(owner).toBe(dst)
						imported.add(storageId)
						pendingBytes -= input.entries[0]!.value.byteLength
					},
					countKvEntriesForTransfer: async () =>
						Number(imported.has(storageId)),
					countSqlRows: async () => ({}),
				}
			},
		},
	} as unknown as Pick<Env, 'STORAGE_RUNNER'>
	const calls: Calls = []
	const args = {
		db,
		effects: createEffects({
			db,
			calls,
			backups: [],
			overrides: {
				isStorageEmpty: (input) => isOwnerStorageEmpty({ env, ...input }),
				copyStorage: (input) => copyOwnerStorage({ env, ...input }),
				planAudit: () => ({
					statements: [db.prepare('INSERT INTO no_such_table VALUES (1)')],
					deliver: async () => {},
				}),
			},
		}),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		skipOrphans: true,
	}
	const before = dumpOwnedRows(sqlite)
	const dry = await runOrgResourceTransfer({ ...args, mode: 'dry-run' })
	expect(dry.summary.counts).toMatchObject({
		saved_packages: 9,
		published_bundle_artifacts: 460,
	})
	probes.length = 0
	const preflight = await runOrgResourceTransfer({
		...args,
		mode: 'dry-run',
		expectedFingerprint: dry.fingerprint,
		deferStorageCheck: true,
	})
	expect(preflight.refusals).toEqual([])
	expect(probes).toHaveLength(0)
	expect(exports).toHaveLength(0)
	const applied = await runOrgResourceTransfer({
		...args,
		mode: 'apply',
		expectedFingerprint: dry.fingerprint,
	})
	expect(probes).toHaveLength(2 * (26 + 9))
	expect(exports).toHaveLength(26)
	expect(new Set(exports).size).toBe(26)
	expect(schemas).toEqual(exports.flatMap((id) => [id, id]))
	expect(peakPendingBytes).toBe(payloadBytes)
	expect(pendingBytes).toBe(0)
	expect(applied.failure).toMatchObject({
		failed_step: 'commit',
		backup_key: expect.any(String),
	})
	expect(applied.backupKey).toBe(applied.failure?.backup_key)
	expect(calls).toContain(`backup:${applied.backupKey}`)
	expect(dumpOwnedRows(sqlite)).toEqual(before)
})

test.each([false, true])(
	'durable storage staging only commits verified moves without a concurrent source deletion (%s)',
	async (deleting) => {
		const { sqlite, db } = await seed()
		const calls: Calls = []
		const transferId = 'staged-transfer'
		const options = {
			db,
			effects: createEffects({ db, calls, backups: [] }),
			actorUserId: 'person-admin',
			fromOrgId: src,
			toOrgId: dst,
			mode: 'apply' as const,
			skipOrphans: true,
			transferId,
		}
		const importMcpServer = vi.spyOn(options.effects, 'importMcpServer')
		const before = dumpOwnedRows(sqlite)
		const manifests: Array<OrgTransferStorageManifest> = []
		const stage = await runOrgResourceTransfer({
			...options,
			storageApply: {
				phase: 'stage',
				async start(manifest) {
					await startOrgTransferStaging(db, { transferId, ...manifest })
					manifests.push(manifest)
				},
			},
		})
		expect(stage).toMatchObject({ outcome: 'planned', applied: false })
		expect(dumpOwnedRows(sqlite)).toEqual(before)
		expect(manifests).toHaveLength(1)
		const [manifest] = manifests
		const journal = { transferId, fingerprint: manifest!.fingerprint }
		const verify = vi.fn(async () => {
			await markOrgTransferStagingVerified(db, journal)
			if (deleting)
				sqlite.exec(
					"UPDATE entity_sources SET deleting_at = CURRENT_TIMESTAMP WHERE id = 'src-alpha'",
				)
			return []
		})
		const result = await runOrgResourceTransfer({
			...options,
			expectedFingerprint: journal.fingerprint,
			storageApply: {
				phase: 'commit',
				manifest: manifest!,
				verify,
				statements: () => commitOrgTransferStagingStatements(db, journal),
				committed: async () => false,
			},
		})
		expect(verify).toHaveBeenCalledOnce()
		expect(importMcpServer).toHaveBeenCalledWith(
			expect.objectContaining({ transferId }),
		)
		expect(result.applied).toBe(!deleting)
		expect(
			sqlite
				.prepare('SELECT state FROM org_transfer_staging WHERE transfer_id = ?')
				.get(transferId),
		).toMatchObject({ state: deleting ? 'staging' : 'committed' })
		expect(
			sqlite
				.prepare('SELECT user_id FROM saved_packages WHERE id = ?')
				.get(pkgA),
		).toMatchObject({ user_id: deleting ? src : dst })
	},
)

test('job owner preflight leaves runnable occurrences with their RunLog owner', async () => {
	const { db } = await seed()
	const job = {
		...packageJob(pkgA, 'nightly', 'src-alpha'),
		enabled: 1,
		claim_token: 'lost-claim',
		lease_expires_at: now,
	}
	const apply = (at: number) =>
		runOrgResourceTransfer({
			db,
			effects: createEffects({ db, calls: [], backups: [] }),
			actorUserId: 'person-admin',
			fromOrgId: src,
			toOrgId: dst,
			mode: 'apply',
			skipOrphans: true,
			now: () => new Date(at),
			applyGate: async () => [
				{ code: 'plan_drifted', message: 'Reached the next gate.' },
			],
		})
	jobsMock.jobs = [job]
	expect(
		(await apply(Date.parse(now))).refusals.map(({ code }) => code),
	).toEqual(['job_running'])
	jobsMock.jobs = [{ ...job, claim_token: null, retry_scheduled_for: now }]
	expect(
		(await apply(Date.parse(now))).refusals.map(({ code }) => code),
	).toEqual(['job_running'])
	jobsMock.jobs = [{ ...job, enabled: 0 }]
	expect(
		(await apply(Date.parse(now) - 1)).refusals.map(({ code }) => code),
	).toEqual(['job_running'])
	expect(
		(await apply(Date.parse(now))).refusals.map(({ code }) => code),
	).toEqual(['plan_drifted'])
	jobsMock.jobs = [{ ...job, expires_at: now }]
	expect(
		(await apply(Date.parse(now))).refusals.map(({ code }) => code),
	).toEqual(['plan_drifted'])
})

test.each([
	['user_oauth_apps', 'replacement.png'],
	['user_oauth_apps', null],
	['mcp_server_settings', 'first.png'],
] as const)(
	'a logo edit on %s before cutover keeps the source change (%s)',
	async (table, replacement) => {
		const { sqlite, db } = await seed()
		const objects = new Set<string>()
		const effects = createEffects({
			db,
			calls: [],
			backups: [],
			overrides: {
				async copyLogo({ toKey }) {
					objects.add(toKey)
				},
				async deleteLogo(key) {
					objects.delete(key)
				},
			},
		})
		const result = await runOrgResourceTransfer({
			db,
			effects,
			actorUserId: 'person-admin',
			fromOrgId: src,
			toOrgId: dst,
			mode: 'apply',
			skipOrphans: true,
			beforeCommit: async () => {
				sqlite
					.prepare(`UPDATE ${table} SET logo_key = ? WHERE user_id = ?`)
					.run(replacement, src)
				return null
			},
		})
		expect(result.failure).toMatchObject({
			committed: false,
			failed_step: 'commit',
		})
		expect(
			sqlite.prepare(`SELECT user_id, logo_key FROM ${table}`).get(),
		).toEqual({ user_id: src, logo_key: replacement })
		expect(objects.size).toBe(0)
	},
)

test.each([false, true])(
	'post-commit source cleanup respects exact logo references after a move (reused: %s)',
	async (reused) => {
		const { sqlite, db } = await seed()
		sqlite.prepare('UPDATE saved_packages SET deleted_at = ?').run(now)
		const appKey = `user-oauth-app-logos/${src}/myapp/0123456789abcdef.webp`
		const serverKey = `user-mcp-server-logos/${src}/server-1/0123456789abcdef.webp`
		sqlite.prepare('UPDATE user_oauth_apps SET logo_key = ?').run(appKey)
		sqlite.prepare('UPDATE mcp_server_settings SET logo_key = ?').run(serverKey)
		const deleted: Array<string> = []
		const assets = {
			async delete(key: string) {
				deleted.push(key)
			},
		}
		const effects = createEffects({
			db,
			calls: [],
			backups: [],
			overrides: {
				async afterCommit({ plan }) {
					// Conversion can retain the source key in another org. A
					// returned MCP server keeps its ID and may refit its favicon.
					sqlite
						.prepare(
							`INSERT INTO orgs (id, slug, created_at, updated_at)
							 VALUES ('org-retained', 'retained', ?, ?)`,
						)
						.run(now, now)
					sqlite
						.prepare(
							`INSERT INTO user_oauth_apps
							 (user_id, slug, provider, client_id, token_url, flow, logo_key)
							 SELECT 'org-retained', slug, provider, client_id, token_url, flow, ?
							 FROM user_oauth_apps WHERE user_id = ?`,
						)
						.run(reused ? appKey : 'other-app.webp', dst)
					sqlite
						.prepare(
							"UPDATE mcp_server_settings SET user_id = ?, logo_key = ? WHERE id = 'server-1'",
						)
						.run(src, reused ? serverKey : 'other-server.webp')
					return runOrgTransferPostCommit({
						env: { APP_DB: db, COMMUNITY_ASSETS: assets } as unknown as Env,
						baseUrl: 'https://example.test',
						plan,
						cleanupOrphans: false,
						scoped: true,
					})
				},
			},
		})
		const result = await runOrgResourceTransfer({
			db,
			effects,
			actorUserId: 'person-admin',
			fromOrgId: src,
			toOrgId: dst,
			mode: 'apply',
			skipOrphans: true,
		})
		expect(result.applied).toBe(true)
		expect(
			result.postCommitWarnings.filter(
				({ subject }) =>
					subject === 'post-commit' ||
					subject?.startsWith('delete source logo'),
			),
		).toEqual([])
		expect(deleted.sort()).toEqual(reused ? [] : [appKey, serverKey].sort())
	},
)

test.each(['expired', 'swept'])(
	'a later logo upload cannot start when the journal is %s',
	async (state) => {
		const { sqlite, db } = await seed()
		sqlite.prepare('UPDATE saved_packages SET deleted_at = ?').run(now)
		sqlite
			.prepare('UPDATE mcp_server_settings SET logo_key = ?')
			.run(`user-mcp-server-logos/${src}/server-1/icon.png`)
		const objects = new Set<string>()
		const uploads: Array<string> = []
		const remove = async (key: string) => {
			objects.delete(key)
		}
		const janitor = {
			APP_DB: db,
			COMMUNITY_ASSETS: { delete: remove },
		} as unknown as Env
		const result = await runOrgResourceTransfer({
			db,
			effects: createEffects({
				db,
				calls: [],
				backups: [],
				overrides: {
					async copyLogo({ toKey }) {
						uploads.push(toKey)
						if (uploads.length > 1) throw new Error('PUT still in flight')
						objects.add(toKey)
						// Advance to the gap between earlier copies and the next PUT.
						sqlite.exec('UPDATE org_transfer_staging SET expires_at_ms = 0')
						if (state === 'swept')
							await sweepOrgTransferStaging(janitor, Date.now() + 10 * 60_000)
					},
					deleteLogo: remove,
				},
			}),
			actorUserId: 'person-admin',
			fromOrgId: src,
			toOrgId: dst,
			mode: 'apply',
			skipOrphans: true,
		})
		// Any second PUT lands after compensation, just as in a lost reply.
		if (uploads[1]) objects.add(uploads[1])
		await sweepOrgTransferStaging(janitor, Date.now() + 20 * 60_000)
		expect(result.failure?.failed_step).toBe('logo_copy')
		expect([...objects]).toEqual([])
		expect(uploads).toHaveLength(1)
	},
)

test('the janitor retries an abandoned logo after its delayed upload wins the immediate delete', async () => {
	const { sqlite, db } = await seed()
	sqlite.prepare('UPDATE saved_packages SET deleted_at = ?').run(now)
	sqlite.exec('DELETE FROM mcp_server_settings')
	const objects = new Set<string>()
	let pending = ''
	const deleted: Array<string> = []
	const request = {
		db,
		mode: 'apply' as const,
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		skipOrphans: true,
	}
	const failed = await runOrgResourceTransfer({
		...request,
		effects: createEffects({
			db,
			calls: [],
			backups: [],
			overrides: {
				async copyLogo({ toKey }) {
					pending = toKey
					throw new Error('The write is still in flight.')
				},
				async deleteLogo(key) {
					deleted.push(key)
					objects.delete(key)
				},
			},
		}),
	})
	expect(failed.failure?.failed_step).toBe('logo_copy')
	expect(deleted).toEqual([pending])
	objects.add(pending)
	const applied = await runOrgResourceTransfer({
		...request,
		effects: createEffects({
			db,
			calls: [],
			backups: [],
			overrides: {
				async copyLogo({ toKey }) {
					objects.add(toKey)
				},
			},
		}),
	})
	expect(applied.applied).toBe(true)
	const live = sqlite
		.prepare('SELECT logo_key FROM user_oauth_apps')
		.get()!.logo_key
	const remove = vi.fn(async (key: string) => {
		objects.delete(key)
	})
	const janitor = {
		APP_DB: db,
		COMMUNITY_ASSETS: { delete: remove },
	} as unknown as Env
	const early = Date.now()
	await sweepOrgTransferStaging(janitor, early)
	expect(remove).not.toHaveBeenCalled()
	remove.mockRejectedValueOnce(new Error('storage unavailable'))
	await sweepOrgTransferStaging(janitor, early + 10 * 60_000)
	expect(remove).toHaveBeenCalledExactlyOnceWith(pending)
	await sweepOrgTransferStaging(janitor, early + 20 * 60_000)
	expect(remove).toHaveBeenCalledTimes(2)
	expect([...objects]).toEqual([live])
	await sweepOrgTransferStaging(janitor, early + 30 * 60_000)
	expect(remove).toHaveBeenCalledTimes(2)
})

test('a direct move with no jobs or storage keeps the winning logo through a lost commit reply and a concurrent rollback', async () => {
	const { sqlite, db } = await seed()
	sqlite.prepare('UPDATE saved_packages SET deleted_at = ?').run(now)
	sqlite.exec('DELETE FROM mcp_server_settings')
	sqlite
		.prepare('UPDATE user_oauth_apps SET logo_key = ?')
		.run(`user-oauth-app-logos/${src}/app/0123456789abcdef-original.png`)
	const objects = new Set<string>()
	const copies: Array<string> = []
	const effects = createEffects({
		db,
		calls: [],
		backups: [],
		overrides: {
			copyLogo: async ({ toKey }) => {
				copies.push(toKey)
				objects.add(toKey)
			},
			deleteLogo: async (key) => {
				objects.delete(key)
			},
		},
	})
	const input = {
		db,
		effects,
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		skipOrphans: true,
	}
	const dry = await runOrgResourceTransfer({ ...input, mode: 'dry-run' })
	const apply = {
		...input,
		mode: 'apply' as const,
		expectedFingerprint: dry.fingerprint,
	}
	let winner: Awaited<ReturnType<typeof runOrgResourceTransfer>> | undefined
	const loser = await runOrgResourceTransfer({
		...apply,
		effects: {
			...effects,
			async copyLogo(copy) {
				await effects.copyLogo(copy)
				// Both plans were reviewed before either batch. Finish the other
				// move while this one is waiting for its upload response.
				winner = await runOrgResourceTransfer({
					...apply,
					beforeCommit: async () => {
						const batch = db.batch.bind(db)
						db.batch = async (statements) => {
							db.batch = batch
							await batch(statements)
							throw new Error('Commit reply lost')
						}
						return null
					},
				})
			},
		},
	})
	expect(winner).toMatchObject({
		outcome: 'applied',
		fingerprint: dry.fingerprint,
		storage: [],
	})
	expect(loser.failure).toMatchObject({
		failed_step: 'commit',
		committed: false,
	})
	expect(copies).toHaveLength(2)
	expect(copies[0]).not.toBe(copies[1])
	// Keep the content tag used in the logo URL across both attempts.
	expect(copies[1]).toMatch(/\/app\/0123456789abcdef-transfer-[a-f0-9-]+\.png$/)
	await sweepOrgTransferStaging(
		{
			APP_DB: db,
			COMMUNITY_ASSETS: { delete: effects.deleteLogo },
		} as unknown as Env,
		Date.now() + 20 * 60_000,
	)
	expect(
		sqlite.prepare('SELECT logo_key FROM org_transfer_logo_copies').all(),
	).toEqual([])
	expect([...objects]).toEqual([copies[1]])
	expect(
		sqlite.prepare('SELECT user_id, logo_key FROM user_oauth_apps').get(),
	).toEqual({ user_id: dst, logo_key: copies[1] })
	expect(
		sqlite
			.prepare(
				'SELECT state, storage_ids_json, job_undo_json FROM org_transfer_staging ORDER BY state',
			)
			.all(),
	).toEqual([
		{ state: 'aborted', storage_ids_json: '[]', job_undo_json: null },
		{ state: 'committed', storage_ids_json: '[]', job_undo_json: null },
	])
})

test.each(['logo_copy', 'mcp_import'])(
	'a lost %s reply rolls back the persisted side copy and allows another attempt',
	async (failedStep) => {
		const { sqlite, db } = await seed()
		const before = dumpOwnedRows(sqlite)
		const logos = new Set<string>()
		const stages = new Map<string, string>()
		let loseReply = true
		const effects = createEffects({
			db,
			calls: [],
			backups: [],
			overrides: {
				async copyLogo({ toKey }) {
					logos.add(toKey)
					if (loseReply && failedStep === 'logo_copy')
						throw new Error('Lost logo reply')
				},
				async deleteLogo(key) {
					logos.delete(key)
				},
				async importMcpServer({ stageId, transfer }) {
					if (stages.has(transfer.row.id))
						return { ok: false, reason: 'already_registered' }
					stages.set(transfer.row.id, stageId)
					if (loseReply && failedStep === 'mcp_import')
						throw new Error('Lost staging reply')
					return { ok: true }
				},
				async discardMcpServerImport({ serverId, stageId }) {
					if (stageId && stages.get(serverId) === stageId)
						stages.delete(serverId)
				},
			},
		})
		const apply = () =>
			runOrgResourceTransfer({
				db,
				effects,
				actorUserId: 'person-admin',
				fromOrgId: src,
				toOrgId: dst,
				mode: 'apply',
				skipOrphans: true,
			})
		const failed = await apply()
		expect(failed.failure).toMatchObject({
			committed: false,
			failed_step: failedStep,
		})
		expect(failed.failure).not.toHaveProperty('failed_undo')
		expect(dumpOwnedRows(sqlite)).toEqual(before)
		expect(logos.size).toBe(0)
		expect(stages.size).toBe(0)
		loseReply = false
		expect((await apply()).applied).toBe(true)
		expect(logos.size).toBe(1)
		expect(stages.size).toBe(1)
	},
)

test('a failure before commit undoes side copies and leaves the source intact', async () => {
	const { sqlite, db } = await seed()
	jobsMock.jobs = [packageJob(pkgA, 'nightly', 'src-alpha')]
	const calls: Calls = []
	const before = dumpOwnedRows(sqlite)
	const effects = createEffects({
		db,
		calls,
		backups: [],
		overrides: {
			planAudit: () => ({
				// Fails inside the batch, after every side copy is done.
				statements: [db.prepare(`INSERT INTO no_such_table VALUES (1)`)],
				deliver: async () => {},
			}),
		},
	})
	const result = await runOrgResourceTransfer({
		db,
		effects,
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})
	expect(result.outcome).toBe('failed')
	expect(result.applied).toBe(false)
	expect(result.failure).toEqual({
		committed: false,
		failed_step: 'commit',
		backup_key: expect.stringMatching(/^org-resource-transfers\//),
		message: expect.stringContaining('no_such_table'),
	})
	expect(calls).toContain(`backup:${result.failure?.backup_key}`)
	expect(result.backupKey).toBe(result.failure?.backup_key)
	expect(dumpOwnedRows(sqlite)).toEqual(before)
	const undo = calls.slice(calls.indexOf(`transferJobs:${src}->${dst}:1`) + 1)
	expect(undo).toEqual([
		`discardMcp:${dst}:server-1`,
		'cleanupTransfer:abort',
		calls
			.find((call) => call.startsWith('copyLogo:'))!
			.replace('copyLogo:', 'deleteLogo:'),
	])
	expectNoSecretMaterial(JSON.stringify(result), sqlite)
})

test('a pinned-wipe statement failure rolls back the org transfer batch', async () => {
	const { sqlite, db } = await seed()
	const before = dumpOwnedRows(sqlite)
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({
			db,
			calls: [],
			backups: [],
			overrides: {
				planPinnedMemberWipes: async () => ({
					statements: [db.prepare('INSERT INTO no_such_table VALUES (1)')],
					afterCommit: async () => [],
				}),
			},
		}),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})

	expect(result.outcome).toBe('failed')
	expect(result.failure).toMatchObject({
		committed: false,
		failed_step: 'commit',
		message: expect.stringContaining('no_such_table'),
	})
	expect(dumpOwnedRows(sqlite)).toEqual(before)
})

test('a failed backup write still names the backup key it tried', async () => {
	const { db } = await seed()
	const calls: Calls = []
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({
			db,
			calls,
			backups: [],
			overrides: {
				writeBackup: async () => {
					throw new Error('Org transfer backup did not verify.')
				},
			},
		}),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})
	expect(result.failure).toEqual({
		committed: false,
		failed_step: 'backup',
		backup_key: expect.stringMatching(
			new RegExp(`^org-resource-transfers/${src}/${dst}/`),
		),
		message: 'Org transfer backup did not verify.',
	})
	expect(calls.filter((call) => !call.startsWith('lease:'))).toEqual([])
})

test('a compensation that fails is reported as failed_undo', async () => {
	const { db } = await seed()
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({
			db,
			calls: [],
			backups: [],
			overrides: {
				importMcpServer: async () => ({
					ok: false,
					reason: 'already_registered',
				}),
				cleanupTransfer: async () => {
					throw new Error('storage runner unavailable')
				},
			},
		}),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})
	expect(result.outcome).toBe('failed')
	expect(result.failure).toEqual({
		committed: false,
		failed_step: 'mcp_import',
		failed_undo: ['transfer staging'],
		backup_key: expect.any(String),
		message: 'MCP server linear could not move: already_registered.',
	})
})

test('a storage copy failure part way stops before any later step', async () => {
	const { sqlite, db } = await seed()
	const calls: Calls = []
	const before = dumpOwnedRows(sqlite)
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({
			db,
			calls,
			backups: [],
			overrides: {
				copyStorage: async () => {
					throw new Error('Storage package:x copy did not verify.')
				},
			},
		}),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})
	expect(result.failure).toMatchObject({
		committed: false,
		failed_step: 'storage_copy',
		message: 'Storage package:x copy did not verify.',
	})
	expect(result.failure).not.toHaveProperty('failed_undo')
	expect(dumpOwnedRows(sqlite)).toEqual(before)
	expect(calls.some((call) => call.startsWith('importMcp'))).toBe(false)
	expect(calls).toContain('cleanupTransfer:abort')
	expect(calls).toContain(
		calls
			.find((call) => call.startsWith('copyLogo:'))!
			.replace('copyLogo:', 'deleteLogo:'),
	)
})

test('a target storage that already holds data is a clash and is never cleared', async () => {
	const { db } = await seed()
	const fullTarget = `package:${pkgB}`
	const isStorageEmpty = async ({ storageId }: { storageId: string }) =>
		storageId !== fullTarget

	const dryRun = await runOrgResourceTransfer({
		db,
		effects: createEffects({
			db,
			calls: [],
			backups: [],
			overrides: { isStorageEmpty },
		}),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'dry-run',
		skipOrphans: true,
	})
	expect(dryRun.summary.clashes).toEqual([
		{
			code: 'target_storage_not_empty',
			message: `storage: ${fullTarget} already holds data in @haveman`,
			table: 'user_storage_buckets',
			subject: fullTarget,
		},
	])

	const calls: Calls = []
	const refused = await runOrgResourceTransfer({
		db,
		effects: createEffects({
			db,
			calls,
			backups: [],
			overrides: { isStorageEmpty },
		}),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})
	expect(refused.outcome).toBe('refused')
	expect(refused.refusals.map((finding) => finding.code)).toEqual([
		'target_storage_not_empty',
	])
	expect(calls.filter((call) => !call.startsWith('lease:'))).toEqual([])

	// The hold rechecks a target filled between the preflight and the copy.
	const raceCalls: Calls = []
	const raced = await runOrgResourceTransfer({
		db,
		effects: createEffects({
			db,
			calls: raceCalls,
			backups: [],
			overrides: {
				copyStorage: async ({ storageId }) => {
					raceCalls.push(`copyStorage:${storageId}`)
					if (storageId === fullTarget) {
						throw new OrgTransferStorageNotEmptyError(
							`Target storage ${storageId} is not empty.`,
						)
					}
					return { storageId, kvEntries: 0, sqlRows: {} }
				},
			},
		}),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})
	expect(raced.failure).toMatchObject({
		failed_step: 'storage_copy',
		message: `Target storage ${fullTarget} is not empty.`,
	})
	expect(raceCalls).toContain('cleanupTransfer:abort')
	expect(raceCalls).not.toContain('cleanupTransfer:commit')
})

test('MCP servers missing from the source hub block and ids taken in the target hub clash', async () => {
	const { db } = await seed()
	hubMock.serverIds = { [dst]: ['server-1'] }
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'dry-run',
		skipOrphans: true,
	})
	expect(result.summary.blockers).toContainEqual({
		code: 'source_hub_missing_mcp_server',
		message:
			"MCP server linear has no connection in @bradhave's hub; reconnect or remove it first.",
		table: 'mcp_server_settings',
		subject: 'linear',
	})
	expect(result.summary.clashes).toContainEqual({
		code: 'target_hub_has_mcp_server',
		message:
			"mcp_server_settings: server id of linear is already registered in @haveman's hub",
		table: 'mcp_server_settings',
		subject: 'linear',
	})
})

test('a post-commit failure still returns the committed result and backup key', async () => {
	const { sqlite, db } = await seed()
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({
			db,
			calls: [],
			backups: [],
			overrides: {
				afterCommit: async () => {
					throw new Error('hub stub exploded')
				},
			},
		}),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})
	expect(result.applied).toBe(true)
	expect(result.backupKey).not.toBeNull()
	expect(result.outcome).toBe('applied')
	expect(result.postCommitWarnings).toEqual([
		{
			code: 'post_commit_step_failed',
			message: 'post-commit: hub stub exploded',
			subject: 'post-commit',
		},
	])
	expect(result.mcpConnections).toEqual([])
	expect(
		sqlite.prepare(`SELECT DISTINCT user_id FROM saved_packages`).all(),
	).toEqual([{ user_id: dst }])
})

test('apply clears search-index debt only for the packages it moves', async () => {
	const { sqlite, db } = await seed()
	for (const packageId of [pkgA, 'debt-of-another-package']) {
		sqlite
			.prepare(
				`INSERT INTO saved_package_search_index_debt (package_id, user_id, embed_text, created_at, updated_at)
				 VALUES (?, ?, 'text', ?, ?)`,
			)
			.run(packageId, src, now, now)
	}
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})
	expect(result.applied).toBe(true)
	expect(
		sqlite
			.prepare(
				`SELECT package_id, user_id FROM saved_package_search_index_debt`,
			)
			.all(),
	).toEqual([{ package_id: 'debt-of-another-package', user_id: src }])
})

test('a ciphertext that does not open fails with a generic message before any write', async () => {
	const { sqlite, db } = await seed()
	sqlite
		.prepare(
			`UPDATE secret_entries SET encrypted_value = ? WHERE name = 'API_KEY'`,
		)
		.run(
			await encryptSecretValue(
				env,
				plaintexts.userSecret,
				userSecretContext(dst),
			),
		)
	const calls: Calls = []
	const before = dumpOwnedRows(sqlite)
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls, backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})
	expect(result.failure).toEqual({
		committed: false,
		failed_step: 'reseal',
		backup_key: null,
		message: 'Could not re-seal encrypted_value for secret API_KEY.',
	})
	expect(calls.filter((call) => !call.startsWith('lease:'))).toEqual([])
	expect(dumpOwnedRows(sqlite)).toEqual(before)
	expectNoSecretMaterial(JSON.stringify(result), sqlite)
})

test('transfer refuses the same org, a missing org, and a suspended org', async () => {
	const { sqlite, db } = await seed()
	const effects = createEffects({ db, calls: [], backups: [] })
	const base = {
		db,
		effects,
		actorUserId: 'person-admin',
		mode: 'dry-run' as const,
		skipOrphans: false,
	}
	await expect(
		runOrgResourceTransfer({ ...base, fromOrgId: src, toOrgId: src }),
	).rejects.toThrow('Source and target org are the same.')
	await expect(
		runOrgResourceTransfer({ ...base, fromOrgId: src, toOrgId: 'nope' }),
	).rejects.toThrow('The target org nope is not live.')
	sqlite.prepare(`UPDATE orgs SET suspended_at = ? WHERE id = ?`).run(now, dst)
	await expect(
		runOrgResourceTransfer({ ...base, fromOrgId: src, toOrgId: dst }),
	).rejects.toThrow('The target org @haveman is suspended.')
})

test('apply refuses with plan_drifted when the plan changed since the reviewed dry-run', async () => {
	const { sqlite, db } = await seed()
	const base = {
		db,
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		skipOrphans: true,
	}
	const first = await runOrgResourceTransfer({
		...base,
		effects: createEffects({ db, calls: [], backups: [] }),
		mode: 'dry-run',
	})
	const again = await runOrgResourceTransfer({
		...base,
		effects: createEffects({ db, calls: [], backups: [] }),
		mode: 'dry-run',
	})
	expect(again.fingerprint).toBe(first.fingerprint)

	sqlite
		.prepare(
			`INSERT INTO secret_entries (bucket_id, name, encrypted_value) VALUES ('bucket-user', 'LATE_KEY', ?)`,
		)
		.run(
			await encryptSecretValue(env, 'late-plaintext', userSecretContext(src)),
		)
	const before = dumpOwnedRows(sqlite)
	const calls: Calls = []
	const drifted = await runOrgResourceTransfer({
		...base,
		effects: createEffects({ db, calls, backups: [] }),
		mode: 'apply',
		expectedFingerprint: first.fingerprint,
	})
	expect(drifted.outcome).toBe('refused')
	expect(drifted.fingerprint).not.toBe(first.fingerprint)
	expect(drifted.refusals).toEqual([
		{
			code: 'plan_drifted',
			message: expect.stringContaining(first.fingerprint),
		},
	])
	expect(calls.filter((call) => !call.startsWith('lease:'))).toEqual([])
	expect(dumpOwnedRows(sqlite)).toEqual(before)

	const applied = await runOrgResourceTransfer({
		...base,
		effects: createEffects({ db, calls: [], backups: [] }),
		mode: 'apply',
		expectedFingerprint: drifted.fingerprint,
	})
	expect(applied.outcome).toBe('applied')
	expect(applied.fingerprint).toBe(drifted.fingerprint)
})

test('a storage bucket registered after dry-run does not drift and is re-pointed', async () => {
	const { sqlite, db } = await seed()
	const storageId = `package:${pkgA}`
	sqlite
		.prepare('DELETE FROM user_storage_buckets WHERE storage_id = ?')
		.run(storageId)
	const base = {
		db,
		effects: createEffects({ db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		skipOrphans: true,
	}
	const before = await runOrgResourceTransfer({ ...base, mode: 'dry-run' })
	sqlite
		.prepare(
			`INSERT INTO user_storage_buckets (user_id, storage_id, kind, created_at, last_seen_at)
		 VALUES (?, ?, 'package', ?, ?)`,
		)
		.run(src, storageId, now, now)
	const after = await runOrgResourceTransfer({ ...base, mode: 'dry-run' })
	expect(after.summary.counts.user_storage_buckets).toBe(1)
	expect(after.summary.storages).toEqual(
		expect.arrayContaining(before.summary.storages),
	)
	expect(after.fingerprint).toBe(before.fingerprint)
	const applied = await runOrgResourceTransfer({
		...base,
		mode: 'apply',
		expectedFingerprint: before.fingerprint,
	})
	expect(applied.outcome).toBe('applied')
	expect(applied.refusals).toEqual([])
	expect(
		sqlite
			.prepare('SELECT user_id FROM user_storage_buckets WHERE storage_id = ?')
			.get(storageId),
	).toEqual({ user_id: dst })
})

test('an enabler outside the target org blocks with a coded finding', async () => {
	const { sqlite, db } = await seed()
	insertEnablement(sqlite, { id: 'enablement-1', enabler: 'person-outsider' })
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'dry-run',
		skipOrphans: true,
	})
	expect(result.summary.enablements).toEqual([
		expect.objectContaining({
			enabler_user_id: 'person-outsider',
			enabler_is_target_member: false,
		}),
	])
	expect(result.refusals).toEqual([
		{
			code: 'enabler_not_target_member',
			message:
				'Enablement alpha webhook:ping is enabled by person-outsider, who is not a member of @haveman. Before apply, add person-outsider to @haveman or turn the enablement off.',
			table: 'enablements',
			subject: 'alpha webhook:ping',
		},
	])
})

test('dry run and apply refuse to move an OAuth source with a pending copy', async () => {
	const { sqlite, db } = await seed()
	const original = sqlite.prepare(
		`SELECT id FROM user_integrations WHERE user_id = ? AND name = 'github'`,
	)
	sqlite.exec(`INSERT INTO platform_oauth_apps (slug, provider, client_id, token_url, authorize_url, flow)
		VALUES ('test-app', 'test', 'client', 'https://example.com/token', 'https://example.com/auth', 'pkce')`)
	sqlite
		.prepare(`INSERT INTO user_integrations (
		user_id, name, platform_app_slug, pending_source_org_id, pending_source_id, pending_source_grant_version
	) SELECT ?, 'pending-copy', 'test-app', user_id, id, oauth_grant_version FROM user_integrations
		WHERE user_id = ? AND name = 'github'`)
		.run(dst, src)
	const args = {
		db,
		effects: createEffects({ db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		skipOrphans: true,
	}
	const plan = await runOrgResourceTransfer({ ...args, mode: 'dry-run' })
	expect(plan.refusals).toContainEqual(
		expect.objectContaining({
			code: 'credential_not_movable',
			subject: 'github',
		}),
	)
	const applied = await runOrgResourceTransfer({
		...args,
		mode: 'apply',
		expectedFingerprint: plan.fingerprint,
	})
	expect(applied.applied).toBe(false)
	expect(applied.refusals).toEqual(plan.refusals)
	expect(original.get(src)).toBeDefined()
})

test('a source credential granted to another org as a personal credential blocks', async () => {
	const { sqlite, db } = await seed()
	const entry = sqlite
		.prepare(`SELECT id FROM secret_entries WHERE name = 'API_KEY'`)
		.get() as { id: string }
	sqlite
		.prepare(
			`INSERT INTO credential_org_grants (credential_id, user_id, org_id, created_at) VALUES (?, ?, ?, ?)`,
		)
		.run(entry.id, src, 'org-elsewhere', now)
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'dry-run',
		skipOrphans: true,
	})
	expect(result.refusals).toEqual([
		{
			code: 'personal_credential_granted_to_org',
			message:
				'secret_entries API_KEY is granted to other orgs as a personal credential; revoke those grants before transferring.',
			table: 'secret_entries',
			subject: entry.id,
		},
	])
})

function insertGrant(
	sqlite: DatabaseSync,
	input: {
		id: string
		resourceId: string
		subjectId: string
		origin: string
		resourceType?: string
		subjectType?: string
	},
) {
	sqlite
		.prepare(
			`INSERT INTO grants (
				id, org_id, resource_type, resource_id, subject_type, subject_id,
				preset, created_by_user_id, created_at, updated_at, origin
			) VALUES (?, ?, ?, ?, ?, ?, 'manage', ?, ?, ?, ?)`,
		)
		.run(
			input.id,
			src,
			input.resourceType ?? 'package',
			input.resourceId,
			input.subjectType ?? 'user',
			input.subjectId,
			input.subjectId,
			now,
			now,
			input.origin,
		)
}

test('a manually made package grant still blocks the transfer', async () => {
	const { sqlite, db } = await seed()
	insertGrant(sqlite, {
		id: 'grant-manual',
		resourceId: pkgA,
		subjectId: 'person-brad',
		origin: 'manual',
	})
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'dry-run',
		skipOrphans: true,
	})
	expect(result.refusals).toEqual([
		expect.objectContaining({
			code: 'grant_names_source_subjects',
			subject: 'grant-manual',
		}),
	])
})

test('creator grants never block: kept for target members, dropped otherwise', async () => {
	const { sqlite, db } = await seed()
	insertGrant(sqlite, {
		id: 'grant-creator-member',
		resourceId: pkgA,
		subjectId: 'person-brad',
		origin: 'created',
	})
	insertGrant(sqlite, {
		id: 'grant-creator-outsider',
		resourceId: pkgB,
		subjectId: 'person-outsider',
		origin: 'created',
	})
	const dryRun = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'dry-run',
		skipOrphans: true,
	})
	expect(dryRun.refusals).toEqual([])
	expect(dryRun.summary.warnings).toContainEqual(
		expect.objectContaining({
			code: 'creator_grant_dropped',
			subject: 'grant-creator-outsider',
		}),
	)
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})
	expect(result.outcome).toBe('applied')
	const rows = sqlite
		.prepare(
			`SELECT id, org_id, deleted_at IS NOT NULL AS deleted FROM grants ORDER BY id`,
		)
		.all()
	expect(rows).toEqual([
		{ id: 'grant-creator-member', org_id: dst, deleted: 0 },
		{ id: 'grant-creator-outsider', org_id: src, deleted: 1 },
	])
})

test('profile grants are dropped on moved resources and kept on ones that stay', async () => {
	const { sqlite, db } = await seed()
	sqlite
		.prepare(
			`INSERT INTO profiles (id, org_id, acting_user_id, name, depth, expires_at, created_by_user_id, created_at, updated_at)
			 VALUES ('prf_agent', ?, 'person-brad', 'Agent profile', 1, '2099-01-01', 'person-brad', ?, ?)`,
		)
		.run(src, now, now)
	insertGrant(sqlite, {
		id: 'grant-profile-package',
		resourceId: pkgA,
		subjectId: 'prf_agent',
		subjectType: 'profile',
		origin: 'manual',
	})
	sqlite.exec(`
		UPDATE grants SET expires_at = '2098-01-01' WHERE id = 'grant-profile-package';
		INSERT INTO grant_permissions VALUES ('grant-profile-package', 'package:execute');
		INSERT INTO grant_permissions VALUES ('grant-profile-package', 'package:read');
	`)
	insertGrant(sqlite, {
		id: 'grant-profile-memory',
		resourceId: 'mem_notes',
		resourceType: 'memory',
		subjectId: 'prf_agent',
		subjectType: 'profile',
		origin: 'manual',
	})
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})
	expect(result.outcome).toBe('applied')
	expect(result.summary.warnings).toContainEqual(
		expect.objectContaining({
			code: 'profile_grant_dropped',
			subject: 'grant-profile-package',
			details: {
				profile_name: 'Agent profile',
				acting_person: 'person-brad',
				app_profile: false,
				permissions: ['package:execute', 'package:read'],
				expires_at: '2098-01-01',
				profile_expires_at: '2099-01-01',
				resource_name: '@bradhave/alpha',
			},
		}),
	)
	const rows = sqlite
		.prepare(
			`SELECT id, org_id, deleted_at IS NOT NULL AS deleted FROM grants ORDER BY id`,
		)
		.all()
	expect(rows).toEqual([
		{ id: 'grant-profile-memory', org_id: src, deleted: 0 },
		{ id: 'grant-profile-package', org_id: src, deleted: 1 },
	])
})

test('a moved app still runs as its publisher through its package profile', async () => {
	const { sqlite, db } = await seed()
	sqlite
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id)
			 VALUES ('publisher', 'publisher@example.com', 'x', 'person-brad', ?)`,
		)
		.run(src)
	sqlite
		.prepare(
			`INSERT OR IGNORE INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, 'person-brad', 'owner', ?)`,
		)
		.run(src, now)
	sqlite.prepare('UPDATE saved_packages SET has_app = 1 WHERE id = ?').run(pkgA)
	sqlite
		.prepare(
			`INSERT INTO profiles (id, org_id, acting_user_id, name, depth, package_app_id, created_by_user_id, created_at, updated_at)
			 VALUES ('profile-app', ?, 'person-brad', 'App profile', 1, ?, 'person-brad', ?, ?)`,
		)
		.run(src, pkgA, now, now)
	sqlite
		.prepare(
			`INSERT INTO package_app_authority (package_id, owner_id, published_by_person_id, profile_id, updated_at)
			 VALUES (?, ?, 'person-brad', 'profile-app', ?)`,
		)
		.run(pkgA, src, now)
	const commit = 'example-commit'
	await recordPackageAppProfileGrantNeeds({
		db,
		orgId: src,
		packageId: pkgA,
		commit,
		siteRole: null,
		grants: [
			{ resourceType: 'org', resourceId: src, permissions: ['org:read'] },
			{
				resourceType: 'package',
				resourceId: pkgB,
				permissions: ['package:read'],
			},
		],
	})
	for (const [id, resourceType, resourceId] of [
		['grant-app-package', 'package', pkgB],
		['grant-app-org', 'org', src],
		['grant-app-stays-behind', 'memory', 'memory-1'],
	]) {
		insertGrant(sqlite, {
			id: id!,
			resourceId: resourceId!,
			resourceType: resourceType!,
			subjectId: 'profile-app',
			subjectType: 'profile',
			origin: 'manual',
		})
	}
	expect(
		await loadPackageAppRunsAs({
			env: { APP_DB: db },
			scope: { orgId: src, packageId: pkgA },
		}),
	).toMatchObject({
		status: 'ready',
		request: { credential: { profileId: 'profile-app' } },
	})

	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'apply',
		skipOrphans: true,
	})
	expect(result.outcome).toBe('applied')
	expect(
		result.summary.warnings.filter(
			(warning) => warning.code === 'profile_grant_dropped',
		),
	).toEqual([
		expect.objectContaining({
			subject: 'grant-app-org',
			details: expect.objectContaining({ app_profile: true }),
		}),
		expect.objectContaining({
			subject: 'grant-app-stays-behind',
			details: expect.objectContaining({
				profile_name: 'App profile',
				acting_person: 'publisher',
				app_profile: true,
			}),
		}),
	])
	expect(
		sqlite
			.prepare(
				'SELECT id, resource_id, org_id FROM grants WHERE deleted_at IS NULL ORDER BY id',
			)
			.all(),
	).toEqual([{ id: 'grant-app-package', resource_id: pkgB, org_id: dst }])
	expect(
		await loadPackageAppRunsAs({
			env: { APP_DB: db },
			scope: { orgId: dst, packageId: pkgA },
		}),
	).toMatchObject({
		status: 'ready',
		request: { credential: { profileId: 'profile-app' } },
	})
	const allowedGrants = await loadPackageAppProfileGrantNeeds({
		db,
		orgId: dst,
		packageId: pkgA,
		commit,
	})
	const approved = await applyApprovedPackageAppProfileGrants({
		env: { ...env, APP_DB: db, AUDIT_DB: createAuditTestDb() } as Env,
		orgId: dst,
		packageId: pkgA,
		commit,
		approvedByUserId: 'person-brad',
		allowedGrants: allowedGrants ?? [],
	})
	expect(approved.status).toBe('granted')
	expect(
		sqlite
			.prepare(
				`SELECT resource_type, resource_id FROM grants
		 WHERE org_id = ? AND subject_id = 'profile-app' AND deleted_at IS NULL
		 ORDER BY resource_type`,
			)
			.all(dst),
	).toEqual([
		{ resource_type: 'org', resource_id: dst },
		{ resource_type: 'package', resource_id: pkgB },
	])
})

test('a package app whose host label would exceed 63 characters blocks the transfer', async () => {
	const { sqlite, db } = await seed()
	const longLeaf = 'a'.repeat(55)
	for (const [id, hasApp] of [
		['pkg-long-app', 1],
		['pkg-long-library', 0],
	] as const) {
		sqlite
			.prepare(
				`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, has_app)
				 VALUES (?, ?, ?, ?, 'desc', ?, ?)`,
			)
			.run(
				id,
				src,
				`@bradhave/${longLeaf}${hasApp}`,
				`${longLeaf}${hasApp}`,
				`src-${id}`,
				hasApp,
			)
	}
	const result = await runOrgResourceTransfer({
		db,
		effects: createEffects({ db, calls: [], backups: [] }),
		actorUserId: 'person-admin',
		fromOrgId: src,
		toOrgId: dst,
		mode: 'dry-run',
		skipOrphans: true,
	})
	expect(
		result.summary.blockers.filter(
			(blocker) => blocker.code === 'package_app_host_label_too_long',
		),
	).toEqual([
		{
			code: 'package_app_host_label_too_long',
			message: `Package app host "${longLeaf}1--haveman" is 65 characters, over the 63 character limit for a hostname label. For @haveman, a package with an app needs a name leaf of at most 54 characters.`,
			table: 'saved_packages',
			subject: `${longLeaf}1`,
		},
	])
})
