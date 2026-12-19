import { env } from 'cloudflare:workers'
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { expect, test, vi } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { buildPackageJobId } from '@kody-internal/shared/jobs/package-job-id.ts'
import type { JobRow } from '@kody-internal/shared/jobs/repo.ts'
import {
	loadPublishedSourceManifestSnapshot,
	readPublishedBundleArtifact,
	readPublishedSourceSnapshot,
	writePublishedCredentialNeeds,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { stageOrgTransferArtifacts } from '#worker/package-transfer/release-cutover.ts'
import type { TransferReleaseReview } from '#worker/package-transfer/release-plan.ts'
import { fingerprintTransferRelease } from '#worker/package-transfer/stage-release.ts'
import { saveOrgTransferArtifactPlans } from '#worker/package-transfer/staged-artifact-journal.ts'
import { verifyOrgTransferArtifactPayloads } from '#worker/package-transfer/staged-artifact-payload.ts'
import { putStagedJson } from '#worker/repo/chunked-kv-staging.ts'
import { listEntitySourcesByIds } from '#worker/repo/entity-sources.ts'
import { writeStagedCheckBundle } from '#worker/repo/staged-check-bundle.ts'
import type { StorageRunner } from '#worker/storage-runner-object.ts'
import { runOrgResourceTransfer } from './apply.ts'
import { defaultOrgTransferEffects } from './effects.ts'
import { cleanupOrgTransferStaging } from './staging-cleanup.ts'
import { sweepOrgTransferStaging } from './staging-janitor.ts'
import {
	stageOrgTransferStorage,
	verifyStagedOrgTransferStorage,
	type OrgTransferStorageManifest,
} from './stage-storage.ts'
import {
	commitOrgTransferStagingStatements,
	markOrgTransferStagingVerified,
	recordOrgTransferJobUndo,
	startOrgTransferStaging,
} from './staging-journal.ts'

vi.mock(
	import('#worker/repo/published-source-sync.ts'),
	async (importOriginal) => ({
		...(await importOriginal()),
		verifyStagedPackageTransferCommit: async () => {},
	}),
)

async function transferFixture() {
	const db = env.APP_DB
	await applyD1Migrations(
		db,
		(env as Env & { TEST_MIGRATIONS: Array<D1Migration> }).TEST_MIGRATIONS,
	)
	const suffix = crypto.randomUUID().slice(0, 8)
	const from = ownerIdFromStored(`fixture-source-${suffix}`)
	const to = ownerIdFromStored(`fixture-target-${suffix}`)
	const actor = { userId: crypto.randomUUID(), username: 'fixture' }
	for (const owner of [from, to]) {
		await db
			.prepare(
				'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)',
			)
			.bind(owner, owner)
			.run()
	}
	return { db, from, to, actor }
}

test.each(['commit', 'occupied target'])(
	'direct guest storage copy holds both owners until cutover and preserves unrelated data on abort (%s)',
	async (scenario) => {
		const { db, from, to, actor } = await transferFixture()
		const id = crypto.randomUUID()
		const storageId = `package:${id}`
		await db
			.prepare(
				"INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id) VALUES (?, ?, ?, 'fixture', 'Fixture', ?)",
			)
			.bind(id, from, `@${from}/fixture`, crypto.randomUUID())
			.run()
		const namespace =
			env.STORAGE_RUNNER as DurableObjectNamespace<StorageRunner>
		const source = namespace.getByName(JSON.stringify([from, storageId]))
		const target = namespace.getByName(JSON.stringify([to, storageId]))
		await source.setValue({ key: 'value', value: 'original' })
		const effects = defaultOrgTransferEffects({
			env: {
				...env,
				JOBS: { listJobsForUser: async () => [] },
			} as unknown as Env,
			actor,
			baseUrl: 'https://example.test',
		})
		const blocked: Array<string> = []
		const result = await runOrgResourceTransfer({
			db,
			effects: {
				...effects,
				reviewReleases: undefined,
				writeBackup: async () => {},
				async copyStorage(copy) {
					if (scenario === 'occupied target')
						await target.setValue({ key: 'value', value: 'other' })
					return effects.copyStorage(copy)
				},
				async cleanupTransfer(cleanup) {
					if (!cleanup.abort) throw new Error('Cleanup temporarily unavailable')
					return effects.cleanupTransfer(cleanup)
				},
				afterCommit: async () => ({
					leftovers: {},
					warnings: [],
					mcpConnections: [],
				}),
			},
			actorUserId: actor.userId,
			fromOrgId: from,
			toOrgId: to,
			mode: 'apply',
			skipOrphans: true,
			beforeCommit: async () => {
				for (const runner of [source, target]) {
					try {
						await runner.setValue({ key: 'value', value: 'late' })
					} catch (error) {
						blocked.push(String(error))
					}
				}
				return null
			},
		})
		const owner = await db
			.prepare('SELECT user_id FROM saved_packages WHERE id = ?')
			.bind(id)
			.first()
		if (scenario === 'occupied target') {
			expect(result.failure).toMatchObject({
				failed_step: 'storage_copy',
				committed: false,
			})
			expect(result.failure?.failed_undo).toBeUndefined()
			expect(owner).toEqual({ user_id: from })
			expect(await source.getValue({ key: 'value' })).toMatchObject({
				value: 'original',
			})
			expect(await target.getValue({ key: 'value' })).toMatchObject({
				value: 'other',
			})
			return
		}
		expect(result.outcome).toBe('applied')
		expect(owner).toEqual({ user_id: to })
		expect(blocked).toEqual([
			expect.stringContaining('storage_moving'),
			expect.stringContaining('storage_moving'),
		])
		expect(result.postCommitWarnings).toContainEqual(
			expect.objectContaining({ code: 'post_commit_step_failed' }),
		)
		await sweepOrgTransferStaging(env, Date.now())
		expect(await source.listValues({})).toMatchObject({ entries: [] })
		expect(await target.getValue({ key: 'value' })).toMatchObject({
			value: 'original',
		})
	},
)

test('nine packages publish 460 verified artifacts and move 26 storage buckets in one cutover', async () => {
	const { db, from, to, actor } = await transferFixture()
	const transferId = crypto.randomUUID()
	const kv = env.BUNDLE_ARTIFACTS_KV
	const reviewed: TransferReleaseReview['reviewed'] = []
	const storage = new Map<string, string>()
	const jobs: Array<JobRow> = []
	const bundles = new Map<string, string>()
	for (let index = 0; index < 9; index++) {
		const id = crypto.randomUUID()
		const kodyId = `package-${index}`
		const sourceId = `source-${index}`
		const repoId = `repo-${index}`
		const ref = `refs/kody/staged/${index}`
		const expectedHead = 'original'
		const commit = 'reviewed'
		const expiresAt = Date.now() + 600_000
		const filesKey = `fixture-files:${sourceId}`
		const files = {
			'package.json': JSON.stringify({
				name: `@${to}/${kodyId}`,
				kody: { description: 'Fixture package' },
			}),
			'index.ts': `export default ${index}`,
		}
		await db.batch([
			db
				.prepare(
					"INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id) VALUES (?, ?, ?, ?, 'Fixture', ?)",
				)
				.bind(id, from, `@${from}/${kodyId}`, kodyId, sourceId),
			db
				.prepare(
					`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, serving_commit, manifest_path, created_at, updated_at)
				VALUES (?, ?, 'package', ?, ?, ?, ?, 'package.json', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
				)
				.bind(sourceId, from, id, repoId, expectedHead, expectedHead),
			db
				.prepare(
					`INSERT INTO package_transfer_staged_releases (repo_id, ref, source_id, branch, old_commit, staged_commit, expires_at)
				VALUES (?, ?, ?, 'main', ?, ?, ?)`,
				)
				.bind(repoId, ref, sourceId, expectedHead, commit, expiresAt),
		])
		storage.set(`package:${id}`, kodyId)
		for (let job = 0; job < (index === 8 ? 1 : 2); job++) {
			const name = `job-${job}`
			const jobId = buildPackageJobId(id, name)
			const storageId = `job:${jobId}`
			storage.set(storageId, `${kodyId}:${name}`)
			jobs.push({
				id: jobId,
				user_id: from,
				callerContextJson: '{}',
				record: {
					id: jobId,
					name,
					sourceId,
					storageId,
					schedule: { type: 'cron', expression: '0 3 * * *' },
					timezone: 'UTC',
				},
			} as JobRow)
		}
		await putStagedJson({ kv, key: filesKey, value: files, expirationTtl: 600 })
		await writePublishedCredentialNeeds({
			env,
			sourceId,
			publishedCommit: commit,
			needs: [],
		})
		const bundle = await writeStagedCheckBundle({
			kv,
			stagingKey: `fixture-bundle:${sourceId}`,
			bundle: {
				mainModule: 'index.ts',
				modules: { 'index.ts': files['index.ts'] },
				dependencies: [],
			},
			writes: new Map(),
		})
		const staged = Array.from({ length: index === 8 ? 52 : 51 }, (_, i) => {
			const entryPoint = `entry-${i}.ts`
			bundles.set(`${sourceId}/${entryPoint}`, files['index.ts'])
			return {
				...bundle,
				target: {
					kind: 'module' as const,
					bundleKind: 'module' as const,
					entryPoint,
				},
			}
		})
		const contentHash = await fingerprintTransferRelease(
			expectedHead,
			files,
			staged,
		)
		reviewed.push({
			id,
			release: {
				stage: {
					packageId: id,
					sourceId,
					repoId,
					expectedHead,
					commit,
					ref,
					branch: 'main',
					contentHash,
					refHash: contentHash,
					filesKey,
					expiresAt,
					bundles: staged,
				},
			},
			approvals: { carried: [], dispositions: [], keepInternetVisible: false },
			cutover: { kodyId, approval: null },
			report: {
				id,
				staging: {
					content_hash: contentHash,
					commit,
					ref,
					expires_at: new Date(expiresAt).toISOString(),
					capability_fingerprint: 'fixture',
				},
				approvals: [],
			},
		})
	}
	const namespace = env.STORAGE_RUNNER as DurableObjectNamespace<StorageRunner>
	const runner = (owner: string, storageId: string) =>
		namespace.get(namespace.idFromName(JSON.stringify([owner, storageId])))
	for (const [storageId, value] of storage) {
		await db
			.prepare(
				`INSERT INTO user_storage_buckets (user_id, storage_id, kind, created_at, last_seen_at)
			VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
			)
			.bind(from, storageId, storageId.startsWith('job:') ? 'job' : 'package')
			.run()
		const source = runner(from, storageId)
		await source.setValue({ key: 'value', value })
		await source.sqlQuery({
			query: 'CREATE TABLE fixture (value TEXT)',
			writable: true,
		})
		await source.sqlQuery({
			query: 'INSERT INTO fixture VALUES (?)',
			params: [value],
			writable: true,
		})
	}
	const bindings = {
		...env,
		JOBS: {
			listJobsForUser: async ({ userId }: { userId: string }) =>
				jobs.filter((job) => job.user_id === userId),
		},
	} as unknown as Env
	const effects = defaultOrgTransferEffects({
		env: bindings,
		actor,
		baseUrl: 'https://example.test',
	})
	const args = {
		db,
		effects: {
			...effects,
			reviewReleases: async () => ({
				reviewed,
				reports: reviewed.map(({ report }) => report),
				hasReviewedPlan: true,
				remember: async () => {},
			}),
			writeBackup: async () => {},
			jobCallerContextJson: async () => '{}',
			transferJobs: async ({
				toUserId,
				jobs: moving,
			}: Parameters<typeof effects.transferJobs>[0]) => {
				for (const { jobId } of moving)
					jobs.find(({ id }) => id === jobId)!.user_id = toUserId
				return { transferred: moving.length }
			},
			afterCommit: async () => ({
				leftovers: {},
				warnings: [],
				mcpConnections: [],
			}),
		},
		actorUserId: actor.userId,
		fromOrgId: from,
		toOrgId: to,
		skipOrphans: true,
		transferId,
	}
	const checkpoints = new Map<string, number>()
	const checkpoint = async <T>(label: string, work: () => Promise<T>) => {
		expect(checkpoints.has(label)).toBe(false)
		const value = await work()
		const size = new TextEncoder().encode(JSON.stringify(value)).byteLength
		expect(size).toBeLessThan(1024 * 1024)
		checkpoints.set(label, size)
		return value
	}
	const dry = await runOrgResourceTransfer({ ...args, mode: 'dry-run' })
	expect(dry.refusals).toEqual([])
	const prepared = await checkpoint('prepare staged storage', async () => {
		let manifest:
			| (OrgTransferStorageManifest & { expiresAt: number })
			| undefined
		let plans: Awaited<ReturnType<typeof saveOrgTransferArtifactPlans>> = []
		const result = await runOrgResourceTransfer({
			...args,
			mode: 'apply',
			expectedFingerprint: dry.fingerprint,
			storageApply: {
				phase: 'stage',
				async start(plan, review) {
					manifest = {
						...plan,
						...(await startOrgTransferStaging(db, { ...plan, transferId })),
					}
					plans = await saveOrgTransferArtifactPlans({ db, transferId, review })
				},
			},
		})
		expect(result).toMatchObject({ outcome: 'planned', refusals: [] })
		if (!manifest) throw new Error('Expected staged transfer manifest')
		return { manifest, plans, result }
	})
	const {
		manifest: { expiresAt, ...manifest },
		plans,
	} = prepared
	expect(manifest.storageIds).toEqual([...storage.keys()].sort())
	expect(plans.reduce((sum, plan) => sum + plan.bundleCount, 0)).toBe(460)
	await stageOrgTransferStorage({
		...manifest,
		env,
		transferId,
		expiresAt,
		checkpoint,
	})
	await stageOrgTransferArtifacts({ env, transferId, plans, checkpoint })
	expect(
		[...checkpoints.keys()].filter(
			(label) =>
				label.startsWith('Stage storage bucket') && label.endsWith(' hold'),
		),
	).toHaveLength(26)
	expect(
		[...checkpoints.keys()].filter((label) =>
			label.startsWith('Stage package artifacts'),
		),
	).toHaveLength(360)

	const owners = async (
		table: 'saved_packages' | 'entity_sources' | 'user_storage_buckets',
	) =>
		(
			await db
				.prepare(
					`SELECT user_id FROM ${table} WHERE user_id IN (?, ?) AND deleted_at IS NULL`,
				)
				.bind(from, to)
				.all<{ user_id: string }>()
		).results.map(({ user_id }) => user_id)
	const publications = () =>
		db
			.prepare(
				'SELECT source_id FROM committed_org_transfer_artifact_publications WHERE transfer_id = ?',
			)
			.bind(transferId)
			.all()
	const expectUncommitted = async () => {
		expect(await owners('saved_packages')).toEqual(Array(9).fill(from))
		expect(await owners('entity_sources')).toEqual(Array(9).fill(from))
		expect(await owners('user_storage_buckets')).toEqual(Array(26).fill(from))
		expect((await publications()).results).toEqual([])
	}
	await expectUncommitted()
	const sourceIds = reviewed.flatMap(({ release }) =>
		'stage' in release ? [release.stage.sourceId] : [],
	)
	const readPublishedSources = () =>
		listEntitySourcesByIds(db, sourceIds, { includeArtifactPublication: true })
	expect(
		(await readPublishedSources()).map(
			(source) => source.artifactPublication?.transferId,
		),
	).toEqual(Array(9).fill(null))
	let verified = false
	const applied = await checkpoint('apply', () =>
		runOrgResourceTransfer({
			...args,
			mode: 'apply',
			expectedFingerprint: dry.fingerprint,
			storageApply: {
				phase: 'commit',
				manifest,
				stagedArtifacts: true,
				async verify() {
					await expectUncommitted()
					await verifyOrgTransferArtifactPayloads(env, transferId)
					const copies = await verifyStagedOrgTransferStorage({
						...manifest,
						env,
						transferId,
					})
					expect(copies).toEqual(
						manifest.storageIds.map((storageId) => ({
							storageId,
							kvEntries: 1,
							sqlRows: { fixture: 1 },
						})),
					)
					await markOrgTransferStagingVerified(db, {
						transferId,
						fingerprint: manifest.fingerprint,
					})
					verified = true
					return copies
				},
				statements: () =>
					commitOrgTransferStagingStatements(db, {
						transferId,
						fingerprint: manifest.fingerprint,
					}),
				committed: async () => false,
				recordJobUndo: (jobs) => recordOrgTransferJobUndo(db, transferId, jobs),
			},
			beforeCommit: async () => {
				expect(verified).toBe(true)
				await expectUncommitted()
				return null
			},
		}),
	)
	expect(applied).toMatchObject({ outcome: 'applied' })
	expect(await owners('saved_packages')).toEqual(Array(9).fill(to))
	expect(await owners('entity_sources')).toEqual(Array(9).fill(to))
	expect(await owners('user_storage_buckets')).toEqual(Array(26).fill(to))
	expect((await publications()).results).toHaveLength(9)
	await checkpoint('finish staged storage', async () => {
		await cleanupOrgTransferStaging({ env, transferId, now: Date.now() })
		return true
	})
	for (const [storageId, value] of storage) {
		const target = runner(to, storageId)
		expect(await target.getValue({ key: 'value' })).toEqual({
			key: 'value',
			value,
		})
		expect(
			await target.sqlQuery({ query: 'SELECT value FROM fixture' }),
		).toMatchObject({
			rows: [{ value }],
		})
	}
	const { results } = await db
		.prepare(
			'SELECT source_id, entry_point, kv_key FROM published_bundle_artifacts WHERE user_id = ?',
		)
		.bind(to)
		.all<{ source_id: string; entry_point: string; kv_key: string }>()
	expect(results).toHaveLength(460)
	expect(
		(
			await db
				.prepare(
					'SELECT source_id, kv_key FROM org_transfer_published_bundle_keys',
				)
				.all<{ source_id: string; kv_key: string }>()
		).results,
	).toEqual(
		expect.arrayContaining(
			results.map(({ source_id, kv_key }) => ({ source_id, kv_key })),
		),
	)
	const seen = new Set<string>()
	for (const { source_id, entry_point, kv_key } of results) {
		const key = `${source_id}/${entry_point}`
		expect(kv_key).toMatch(new RegExp(`^org-transfer-artifacts:${transferId}:`))
		expect(
			(await readPublishedBundleArtifact({ env, kvKey: kv_key }))?.modules,
		).toEqual({
			'index.ts': bundles.get(key),
		})
		seen.add(key)
	}
	expect(seen).toEqual(new Set(bundles.keys()))
	const publishedSources = await readPublishedSources()
	expect(
		publishedSources.map((source) => source.artifactPublication?.transferId),
	).toEqual(Array(9).fill(transferId))
	for (const source of publishedSources) {
		const snapshot = await loadPublishedSourceManifestSnapshot({
			env,
			userId: to,
			source,
		})
		expect(JSON.parse(snapshot?.manifestContent ?? 'null')).toMatchObject({
			kody: { description: 'Fixture package' },
		})
	}
	for (const pkg of reviewed) {
		if (!('stage' in pkg.release)) throw new Error('Expected staged release')
		const { sourceId, commit } = pkg.release.stage
		expect(
			await readPublishedSourceSnapshot({
				env,
				sourceId,
				publishedCommit: commit,
			}),
		).toMatchObject({
			files: { 'index.ts': bundles.get(`${sourceId}/entry-0.ts`) },
		})
	}
}, 120_000)
