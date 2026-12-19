import { jobsMock } from '#worker/test-support/org-transfer-mocks.ts'
import { expect, test, vi } from 'vitest'
import { addPackage } from '#worker/test-support/credential-transfer.ts'
import { runOrgResourceTransfer } from './apply.ts'
import { sweepOrgTransferStaging } from './staging-janitor.ts'
import { runOrgTransferPostCommit } from './post-commit.ts'
import type { OrgTransferStorageManifest } from './stage-storage.ts'
import {
	commitOrgTransferStagingStatements,
	markOrgTransferStagingVerified,
	startOrgTransferStaging,
} from './staging-journal.ts'
import { copyOwnerStorage, isOwnerStorageEmpty } from './storage-copy.ts'

import {
	type Calls,
	createEffects,
	dst,
	dumpOwnedRows,
	now,
	packageJob,
	pkgA,
	seed,
	src,
} from '#worker/test-support/org-transfer.ts'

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
