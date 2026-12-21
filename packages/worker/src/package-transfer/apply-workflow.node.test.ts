import type { WorkflowEvent, WorkflowStep } from 'cloudflare:workers'
import { expect, test, vi } from 'vitest'
import {
	OrgTransferApplyWorkflow,
	runOrgTransferApply,
	type PackageTransferDryRunPayload,
} from './apply-workflow.ts'
import {
	PackageTransferPlanningDeadline,
	runPackageTransfer,
	scanPackageTransferSourceReferences,
} from './run.ts'
import {
	applyCredentialDigestPageSize,
	callerScopesDeferredReason,
	workflowCredentialUseBudget,
	workflowCredentialUsePageSize,
} from './credential-use.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { dst, now, pkgA, seed, src } from '#worker/test-support/org-transfer.ts'
import {
	listArtifactServerRefs,
	resolveArtifactSourceRepo,
} from '#worker/repo/artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { writePublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { reviewFilesInventory } from '#worker/org-transfer/files-inventory.ts'
import { runScheduledLane } from '#worker/scheduled/scheduled-lanes.ts'
import { sweepOrgTransferStaging } from '#worker/org-transfer/staging-janitor.ts'
import { transferArtifactKey } from '#worker/package-runtime/transfer-artifact-keys.ts'
import { stageOrgTransferArtifacts } from './release-cutover.ts'
import type { TransferReleaseReview } from './release-plan.ts'
import { saveOrgTransferArtifactBatch } from './staged-artifact-journal.ts'
import { transferPayloadWriter } from './staged-artifact-payload.ts'
import { TransferCheckpointRefused } from './stage-release.ts'
import {
	backgroundTransferStagingTtlSeconds,
	packageTransferPlanningWindows,
} from './planning-windows.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import {
	scanCredentialSourceUsage,
	type CredentialSourceUsageScan,
} from './credentials.ts'

vi.mock('@sentry/cloudflare', async (importOriginal) => ({
	...(await importOriginal<typeof import('@sentry/cloudflare')>()),
	instrumentWorkflowWithSentry: (_options: unknown, entrypoint: unknown) =>
		entrypoint,
}))
vi.mock(import('./run.ts'), async (importOriginal) => ({
	...(await importOriginal()),
	runPackageTransfer: vi.fn(),
	scanPackageTransferSourceReferences: vi.fn(async () => ({
		scanned: 0,
		next_cursor: null,
		references: [],
		warnings: [],
	})),
}))
vi.mock(import('./release-cutover.ts'), async (importOriginal) => {
	const original = await importOriginal()
	return {
		...original,
		stageOrgTransferArtifacts: vi.fn(original.stageOrgTransferArtifacts),
	}
})
vi.mock('./credentials.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('./credentials.ts')>()),
	scanCredentialSourceUsage: vi.fn(),
}))
vi.mock('#worker/identity/permissions-db.ts', () => ({
	isActiveSiteAdmin: async () => true,
}))
vi.mock('#worker/org-transfer/files-inventory.ts', () => ({
	reviewFilesInventory: vi.fn(),
}))
vi.mock(
	import('#worker/repo/published-source-sync.ts'),
	async (importOriginal) => ({
		...(await importOriginal()),
		reconcileStagedPackageTransferBranch: async () => 'fast_forwarded' as const,
	}),
)
vi.mock(import('#worker/repo/artifacts.ts'), async (importOriginal) => {
	const original = await importOriginal()
	return {
		...original,
		listArtifactServerRefs: vi.fn(original.listArtifactServerRefs),
		resolveArtifactSourceRepo: vi.fn(original.resolveArtifactSourceRepo),
	}
})
const { listJobsForUser } = vi.hoisted(() => ({
	listJobsForUser: vi.fn<() => Promise<Array<unknown>>>(async () => []),
}))
vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({ listJobsForUser }),
}))

function dryRunEvent(timestamp = new Date()) {
	return {
		instanceId: 'job',
		workflowName: 'org-transfer',
		timestamp,
		payload: {
			dryRun: true,
			actor: { userId: 'person-admin', username: null },
			baseUrl: 'https://example.test',
			fromOrgId: 'from',
			toOrgId: 'to',
			packageIds: ['package'],
			enablements: 'leave',
		},
	} satisfies WorkflowEvent<PackageTransferDryRunPayload>
}

test('dry-run workflow rechecks ownership for every new checkpoint and does not stage after revocation', async () => {
	let owned = ['from', 'to']
	const env = {
		APP_DB: {
			prepare: () => ({
				bind: () => ({
					all: async () => ({ results: owned.map((org_id) => ({ org_id })) }),
				}),
			}),
		},
	} as unknown as Env
	const work = vi.fn(async () => 'staged')
	vi.mocked(runPackageTransfer).mockImplementationOnce(
		async ({ background, enablements }) => {
			expect(enablements).toBe('leave')
			const checkpoint = background!.checkpoint!
			expect(await checkpoint('first', work)).toBe('staged')
			const build = background!.timings!.startBuilds('package', 2)
			build.startStep(1).finish(true)
			const failed = build.startStep(2)
			failed.recordError('Cannot resolve package; api_key=fixture-not-a-secret')
			failed.finish(false)
			build.finish()
			owned = ['to']
			await checkpoint('next', work)
			throw new Error('Expected staging to be refused')
		},
	)
	const entry = new OrgTransferApplyWorkflow({} as ExecutionContext, env)
	const event = dryRunEvent()
	const step = {
		do: async (
			_name: string,
			configOrWork: unknown,
			attempt?: () => Promise<unknown>,
		) => await (attempt ?? (configOrWork as () => Promise<unknown>))(),
	} as WorkflowStep
	expect(await entry.run(event, step)).toMatchObject({
		enablements: 'leave',
		outcome: 'refused',
		plan: null,
		reason: expect.stringContaining('nothing moved'),
		timings: [
			expect.objectContaining({
				phase: 'builds',
				build_progress: expect.objectContaining({
					steps_completed: 1,
					steps_total: 2,
					steps: expect.arrayContaining([
						expect.objectContaining({
							last_error_message: 'Cannot resolve package; api_key=[redacted]',
						}),
					]),
				}),
			}),
		],
	})
	expect(work).toHaveBeenCalledTimes(1)
})

test('expired or hung authorization refuses without invoking the planner', async () => {
	vi.useFakeTimers()
	try {
		vi.mocked(runPackageTransfer).mockClear()
		const entry = new OrgTransferApplyWorkflow(
			{} as ExecutionContext,
			{} as Env,
		)
		const step = { do: vi.fn(() => new Promise(() => {})) }
		const expired = await entry.run(
			dryRunEvent(new Date(Date.now() - 40 * 60_000)),
			step as unknown as WorkflowStep,
		)
		expect(expired).toMatchObject({
			outcome: 'refused',
			plan: null,
			reason: expect.stringContaining('No fingerprint'),
		})
		expect(step.do).not.toHaveBeenCalled()
		const pending = entry.run(
			dryRunEvent(new Date(Date.now() - 40 * 60_000 + 1_000)),
			step as unknown as WorkflowStep,
		)
		await vi.advanceTimersByTimeAsync(1_000)
		expect(await pending).toMatchObject({
			outcome: 'refused',
			plan: null,
			reason: expect.stringContaining('authorization'),
			progress: { packages_staged: 0, packages_total: 1, current_wave: null },
		})
		expect(step.do).toHaveBeenCalledWith(
			'authorize dry run',
			expect.objectContaining({
				timeout: '1 seconds',
				retries: { limit: 0, delay: '1 second' },
			}),
			expect.any(Function),
		)
		expect(runPackageTransfer).not.toHaveBeenCalled()
	} finally {
		vi.useRealTimers()
	}
})

test('oversized checkpoint results replay from a bounded reference and deterministic refusals do not retry', async () => {
	const { kv } = createMemoryKvNamespace()
	const put = vi.spyOn(kv, 'put')
	const env = {
		BUNDLE_ARTIFACTS_KV: kv,
		APP_DB: {
			prepare: () => ({
				bind: () => ({
					all: async () => ({
						results: [{ org_id: 'from' }, { org_id: 'to' }],
					}),
				}),
			}),
		},
	} as unknown as Env
	const longResult = Array.from({ length: 512 }, (_, index) => ({
		target: `${index}${'a'.repeat(2400)}`,
	}))
	const work = vi.fn(async () => longResult)
	const steps = new Map<string, unknown>()
	vi.mocked(runPackageTransfer).mockImplementationOnce(
		async ({ background, stagingTtlSeconds }) => {
			expect(stagingTtlSeconds).toBe(backgroundTransferStagingTtlSeconds)
			const checkpoint = background!.checkpoint!
			expect(await checkpoint('large', work)).toEqual(longResult)
			expect(await checkpoint('large', work)).toEqual(longResult)
			await checkpoint('missing-dependency', async () => {
				throw new TransferCheckpointRefused(
					'Dependency "@target/missing" is unavailable. No fingerprint was issued.',
				)
			})
			throw new Error('Expected checkpoint refusal')
		},
	)
	const step = {
		do: async (
			name: string,
			_config: unknown,
			attempt: () => Promise<unknown>,
		) => {
			if (!steps.has(name)) steps.set(name, await attempt())
			return steps.get(name)
		},
	} as WorkflowStep
	const entry = new OrgTransferApplyWorkflow({} as ExecutionContext, env)
	expect(await entry.run(dryRunEvent(), step)).toMatchObject({
		outcome: 'refused',
		plan: null,
		reason: expect.stringContaining('Dependency "@target/missing"'),
	})
	expect(JSON.stringify(steps.get('large')).length).toBeLessThan(256)
	expect(work).toHaveBeenCalledOnce()
	expect(put).toHaveBeenCalledWith(
		expect.stringMatching(/^package-transfer:checkpoint:/u),
		expect.any(String),
		{ expirationTtl: backgroundTransferStagingTtlSeconds },
	)
	expect(steps.get('missing-dependency')).toMatchObject({
		refused: expect.stringContaining('No fingerprint'),
	})
})

test.each(['branch mismatch', 'snapshot-only remote', 'transient Git error'])(
	'workflow dry run handles a release checkpoint with %s',
	async (scenario) => {
		const { db, sqlite } = await seed()
		const { kv } = createMemoryKvNamespace()
		const event = dryRunEvent()
		event.payload.fromOrgId = src
		event.payload.toOrgId = dst
		event.payload.packageIds = [pkgA]
		for (const org of [src, dst]) {
			sqlite
				.prepare(
					"INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)",
				)
				.run(org, event.payload.actor.userId, now)
		}
		sqlite
			.prepare('UPDATE saved_packages SET is_internet_visible = 1 WHERE id = ?')
			.run(pkgA)
		const sourceId = 'src-alpha'
		sqlite
			.prepare(
				"UPDATE entity_sources SET manifest_path = 'package.json' WHERE id = ?",
			)
			.run(sourceId)
		const env = {
			APP_DB: db,
			BUNDLE_ARTIFACTS_KV: kv,
			CLOUDFLARE_API_BASE_URL: 'http://localhost:8790',
			REPO_SESSION: {},
			STORAGE_RUNNER: {
				idFromName: (name: string) => name,
				get: () => ({ isEmptyForTransfer: async () => true }),
			},
		} as unknown as Env
		await writePublishedSourceSnapshot({
			env,
			source: (await getEntitySourceById(db, sourceId))!,
			files: {
				'package.json': JSON.stringify({
					name: '@bradhave/alpha',
					kody: { id: 'alpha', description: 'Fixture package' },
				}),
			},
		})
		vi.mocked(resolveArtifactSourceRepo).mockResolvedValue({
			info: async () => ({
				remote:
					scenario === 'snapshot-only remote'
						? 'http://localhost:8790/repo.git'
						: 'https://artifacts.example.test/repo.git',
				defaultBranch: 'main',
			}),
			createToken: async () => ({ plaintext: 'fixture' }),
		} as Awaited<ReturnType<typeof resolveArtifactSourceRepo>>)
		const gitError = new Error('Git service temporarily unavailable')
		const refs = vi.mocked(listArtifactServerRefs)
		refs.mockClear()
		if (scenario === 'branch mismatch')
			refs.mockResolvedValueOnce([
				{ ref: 'refs/heads/main', oid: 'other-commit' },
			])
		if (scenario === 'transient Git error') refs.mockRejectedValue(gitError)
		const releaseErrors: Array<unknown> = []
		const releaseResults: Array<unknown> = []
		const step = {
			do: async (
				name: string,
				config: { retries?: { limit: number } },
				work: () => Promise<unknown>,
			) => {
				if (!name.endsWith('-release')) return await work()
				for (let retries = 0; ; retries++) {
					try {
						const value = await work()
						releaseResults.push(value)
						return value
					} catch (error) {
						releaseErrors.push(error)
						if (retries >= (config.retries?.limit ?? 0)) throw error
					}
				}
			},
		} as WorkflowStep
		const realRun = await vi.importActual<{
			runPackageTransfer: typeof runPackageTransfer
		}>('./run.ts')
		vi.mocked(runPackageTransfer).mockImplementationOnce(
			realRun.runPackageTransfer,
		)
		try {
			const result = await new OrgTransferApplyWorkflow(
				{} as ExecutionContext,
				env,
			).run(event, step)
			if (scenario === 'transient Git error') {
				expect(result).toMatchObject({ outcome: 'refused', plan: null })
				expect(releaseErrors).toEqual([gitError, gitError, gitError])
				expect(releaseResults).toEqual([])
				return
			}
			const failure = 'staged_git_ref_unavailable'
			const stagingMessage =
				'The source default branch does not match the published commit. Publish or reconcile the source branch, then run a fresh dry run.'
			expect(releaseErrors).toEqual([])
			expect(releaseResults).toEqual([
				{
					completed: JSON.stringify({
						failure,
						...(scenario === 'branch mismatch' && { stagingMessage }),
					}),
				},
			])
			expect(refs).toHaveBeenCalledTimes(scenario === 'branch mismatch' ? 1 : 0)
			expect(result).toMatchObject({
				plan: {
					summary: {
						package_releases: [
							{
								id: pkgA,
								staging: {
									failure,
									...(scenario === 'branch mismatch' && {
										message: stagingMessage,
									}),
								},
								approvals: expect.arrayContaining([
									expect.objectContaining({
										kind: 'internet_visibility',
										action: 'reset',
										reason: 'release_cannot_be_staged',
										staging_failure: failure,
									}),
								]),
							},
						],
					},
				},
			})
		} finally {
			refs.mockReset()
			vi.mocked(resolveArtifactSourceRepo).mockReset()
		}
	},
)

test('workflow deadline refusal preserves staged package and current wave progress without a fingerprint', async () => {
	vi.mocked(runPackageTransfer).mockImplementationOnce(
		async ({ background }) => {
			const timings = background!.timings!
			timings.setStagingTotal(3)
			timings.packageStaged('first')
			const build = timings.startBuilds('second', 6)
			build.startStep(1)
			build.startStep(2).finish(true)
			build.startStep(3)
			throw new PackageTransferPlanningDeadline('No fingerprint was issued.')
		},
	)
	const entry = new OrgTransferApplyWorkflow({} as ExecutionContext, {} as Env)
	const step = { do: async () => null } as unknown as WorkflowStep
	const result = await entry.run(dryRunEvent(), step)
	expect(result).toMatchObject({
		outcome: 'refused',
		plan: null,
		progress: {
			packages_staged: 1,
			packages_total: 3,
			current_wave: { index: 1, total: 6 },
		},
	})
	expect(result).not.toHaveProperty('fingerprint')
})

test.each([false, true])(
	'planning has a hard stop with recent checkpoint progress = %s',
	async (progress) => {
		vi.useFakeTimers()
		try {
			const startedAt = Date.now()
			const { deadline, clock, checkpointCompleted, credentialScanCutoff } =
				packageTransferPlanningWindows(
					startedAt,
					backgroundTransferStagingTtlSeconds * 1_000,
				)
			expect(deadline - startedAt).toBe(40 * 60_000)
			expect(credentialScanCutoff - startedAt).toBe(50 * 60_000)
			const result = withDeadline(
				{ label: 'planning', timeoutMs: deadline - startedAt, clock },
				() => new Promise<never>(() => {}),
			)
			const settled = vi.fn()
			const failure = result.catch(settled)
			await vi.advanceTimersByTimeAsync(40 * 60_000 - 1_000)
			if (progress) checkpointCompleted()
			await vi.advanceTimersByTimeAsync(1_000)
			if (progress) {
				expect(settled).not.toHaveBeenCalled()
				await vi.advanceTimersByTimeAsync(5 * 60_000 - 1)
				checkpointCompleted()
				expect(settled).not.toHaveBeenCalled()
				await vi.advanceTimersByTimeAsync(1)
			}
			await failure
			expect(settled).toHaveBeenCalledOnce()
			expect(Date.now() - startedAt).toBe((progress ? 45 : 40) * 60_000)
		} finally {
			vi.useRealTimers()
		}
	},
)

function usagePage(
	next_cursor: string | null,
	overrides: Partial<CredentialSourceUsageScan> = {},
): CredentialSourceUsageScan {
	return {
		scanned: 2,
		next_cursor,
		source_users: [],
		unknown: [],
		blockers: [],
		warnings: [],
		digests: [['package-a', 'digest']],
		cached: 0,
		cache_bound: true,
		stopped_at: next_cursor
			? { package_id: next_cursor, package: next_cursor, reason: 'budget' }
			: null,
		...overrides,
	}
}

function combinedDryRun(credentialUseCursor?: string) {
	const event = dryRunEvent()
	return {
		...event,
		payload: {
			...event.payload,
			credentialIds: ['credential'],
			...(credentialUseCursor ? { credentialUseCursor } : {}),
		},
	} satisfies WorkflowEvent<PackageTransferDryRunPayload>
}

function ownedEnv(readStalledPackage?: () => Promise<{ name: string }>) {
	return {
		APP_DB: {
			prepare: (sql: string) => ({
				bind: () => ({
					first: async () =>
						sql.includes('SELECT name FROM saved_packages')
							? readStalledPackage?.()
							: sql.includes('FROM package_transfers')
								? null
								: {
										id: 'from',
										slug: 'source',
										suspended_at: null,
									},
					all: async () => ({
						results: sql.includes('SELECT source_id FROM saved_packages')
							? [{ source_id: 'moving-source' }]
							: [{ org_id: 'from' }, { org_id: 'to' }],
					}),
				}),
			}),
		},
	} as unknown as Env
}

function cachingStep() {
	const steps = new Map<string, unknown>()
	const step = {
		do: async (
			name: string,
			configOrWork: unknown,
			attempt?: () => Promise<unknown>,
		) => {
			if (!steps.has(name))
				steps.set(
					name,
					await (attempt ?? (configOrWork as () => Promise<unknown>))(),
				)
			return steps.get(name)
		},
	} as WorkflowStep
	return { step, steps }
}

test('exhausted cleanup preserves the committed result and reconciles pending branches before the janitor runs', async () => {
	const { db, sqlite } = await seed()
	sqlite
		.prepare(
			"INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, 'person-brad', 'owner', CURRENT_TIMESTAMP)",
		)
		.run(src)
	const instanceId = 'cleanup-exhausted'
	const env = {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: createMemoryKvNamespace().kv,
		REPO_SESSION: {},
	} as unknown as Env
	const plan = {
		summary: { from: { id: src, slug: 'bradhave' } },
		fingerprint: 'reviewed',
		applied: false,
		outcome: 'planned',
		refusals: [],
		failure: null,
		backupKey: null,
	} as unknown as Awaited<ReturnType<typeof runPackageTransfer>>
	vi.mocked(runPackageTransfer)
		.mockResolvedValueOnce(plan)
		.mockImplementationOnce(async ({ storageApply }) => {
			if (storageApply?.phase !== 'stage') throw new Error('Expected staging')
			await storageApply.start({
				from: src,
				to: dst,
				fingerprint: plan.fingerprint,
				storageIds: [],
			})
			return plan
		})
		.mockImplementationOnce(async ({ storageApply }) => {
			if (storageApply?.phase !== 'commit') throw new Error('Expected commit')
			await storageApply.verify()
			await db.batch([
				...storageApply.statements(),
				db
					.prepare(`INSERT INTO package_transfers
					(id, from_org_id, to_org_id, actor_user_id, package_ids_json, redirects_json,
					 fingerprint, backup_key, created_at)
					VALUES (?, ?, ?, 'person-brad', ?, '[]', 'reviewed', 'backup', CURRENT_TIMESTAMP)`)
					.bind(instanceId, src, dst, JSON.stringify([pkgA])),
				db
					.prepare(`INSERT INTO package_transfer_staged_releases
					(repo_id, ref, source_id, branch, old_commit, staged_commit, expires_at, transfer_id, state)
					VALUES ('repo', 'ref', 'src-alpha', 'main', 'old', 'new', ?, ?, 'pending')`)
					.bind(Date.now() + 60_000, instanceId),
			])
			return {
				...plan,
				applied: true,
				outcome: 'applied',
				backupKey: 'backup',
				postCommitWarnings: [
					{ code: 'post_commit_step_failed', message: 'Earlier warning' },
				],
				mcpConnections: [],
			}
		})
	const step = {
		do: async (
			name: string,
			_config: unknown,
			work: () => Promise<unknown>,
		) => {
			if (name === 'finish staged storage')
				throw new Error('Cleanup retries exhausted')
			return work()
		},
	} as WorkflowStep
	const result = await runOrgTransferApply({
		env,
		instanceId,
		step,
		payload: {
			fromOrgId: src,
			toOrgId: dst,
			actor: { userId: 'person-brad', username: null },
			baseUrl: 'https://example.test',
			expectedFingerprint: 'reviewed',
			packageIds: [pkgA],
			credentialIds: [],
		},
	})
	expect(result).toMatchObject({
		outcome: 'applied',
		applied: true,
		backup_key: 'backup',
		post_commit_warnings: [
			{ message: 'Earlier warning' },
			{
				code: 'post_commit_step_failed',
				message: expect.stringContaining('cleanup'),
			},
		],
	})
	expect(
		sqlite
			.prepare(
				'SELECT state FROM package_transfer_staged_releases WHERE transfer_id = ?',
			)
			.get(instanceId),
	).toEqual({ state: 'reconciled' })
	const journal = () =>
		sqlite
			.prepare(
				'SELECT state, cleaned_at_ms FROM org_transfer_staging WHERE transfer_id = ?',
			)
			.get(instanceId)
	expect(journal()).toEqual({ state: 'committed', cleaned_at_ms: null })
	const now = Date.now()
	await sweepOrgTransferStaging(env, now)
	expect(journal()).toEqual({ state: 'committed', cleaned_at_ms: now })
})

test.each([1, 2])(
	'cleans artifacts after a refused apply (successful artifact checkpoint attempt %i)',
	async (attempt) => {
		const { db, sqlite } = await seed()
		sqlite
			.prepare(
				"INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, 'person-brad', 'owner', CURRENT_TIMESTAMP)",
			)
			.run(src)
		const { kv, store } = createMemoryKvNamespace({ canonical: 'keep' })
		const env = { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env
		const transferId = 'refused-artifact-cutover'
		const sourceId = 'src-alpha'
		const review = {
			reviewed: [
				{
					cutover: { kodyId: 'alpha' },
					release: { stage: { sourceId, bundles: [{}] } },
				},
			],
		} as unknown as TransferReleaseReview
		const refusal = {
			code: 'target_entry_exists',
			message: 'Target credential already exists.',
		} as const
		const keys = ['snapshot', 'manifest', 'module', 'importable'].map((key) =>
			transferArtifactKey(key, transferId),
		)
		vi.mocked(stageOrgTransferArtifacts).mockImplementationOnce(
			async ({ checkpoint, plans }) => {
				expect(plans).toEqual([{ sourceId, bundleCount: 1 }])
				const write = transferPayloadWriter(env, transferId)
				for (const part of [
					'snapshot',
					'linked batch 1',
					'template batch 1',
					'bundle batch 1',
				]) {
					await checkpoint(`Stage package artifacts 1 ${part}`, async () => {
						if (part === 'snapshot') {
							for (const key of keys.slice(0, 2)) await write(key, 'staged')
						} else if (part === 'bundle batch 1') {
							for (const key of keys.slice(2)) await write(key, 'staged')
							await saveOrgTransferArtifactBatch({
								db,
								transferId,
								sourceId,
								batchIndex: 0,
								rows: [],
							})
						}
						return true
					})
				}
			},
		)
		const base = {
			summary: { from: { id: src, slug: 'bradhave' } },
			fingerprint: 'reviewed',
			applied: false,
			outcome: 'planned',
			refusals: [],
			failure: null,
			backupKey: null,
		} as unknown as Awaited<ReturnType<typeof runPackageTransfer>>
		vi.mocked(runPackageTransfer)
			.mockResolvedValueOnce(base)
			.mockImplementationOnce(async ({ storageApply }) => {
				if (storageApply?.phase !== 'stage') throw new Error('Expected staging')
				await storageApply.start(
					{ from: src, to: dst, fingerprint: 'reviewed', storageIds: [] },
					review,
				)
				return base
			})
			.mockImplementationOnce(async ({ storageApply }) => {
				expect(storageApply?.phase).toBe('commit')
				expect([...store.keys()]).toEqual(['canonical', ...keys])
				return { ...base, outcome: 'refused', refusals: [refusal] }
			})
		const step = {
			do: async (
				name: string,
				_config: unknown,
				work: (context: { attempt: number }) => Promise<unknown>,
			) => work({ attempt: name.endsWith('bundle batch 1') ? attempt : 1 }),
		} as WorkflowStep
		expect(
			await runOrgTransferApply({
				env,
				instanceId: transferId,
				step,
				payload: {
					fromOrgId: src,
					toOrgId: dst,
					actor: { userId: 'person-brad', username: null },
					baseUrl: 'https://example.test',
					expectedFingerprint: 'reviewed',
					packageIds: [pkgA],
					credentialIds: [],
				},
			}),
		).toMatchObject({ outcome: 'refused', refusals: [refusal] })
		const journal = () =>
			sqlite
				.prepare(
					'SELECT state, expires_at_ms, cleaned_at_ms, cleanup_attempted_at_ms FROM org_transfer_staging WHERE transfer_id = ?',
				)
				.get(transferId)!
		const counts = () =>
			[
				'org_transfer_staged_resources',
				'org_transfer_artifact_plans',
				'org_transfer_artifact_batches',
				'org_transfer_artifact_publications',
			].map(
				(table) =>
					sqlite
						.prepare(
							`SELECT COUNT(*) AS count FROM ${table} WHERE transfer_id = ?`,
						)
						.get(transferId)?.count,
			)
		const expiresAt = Number(journal().expires_at_ms)
		expect(journal().state).toBe('aborted')
		if (attempt === 1) {
			expect(journal().cleaned_at_ms).toBeLessThan(expiresAt)
		} else {
			const graceEnds = expiresAt + 180_000
			const tick = (ms: number) =>
				runScheduledLane({
					env,
					lane: 'repo_session_cleanup',
					scheduledAt: new Date(ms),
				})
			expect(journal().cleaned_at_ms).toBeNull()
			await tick(graceEnds - 859)
			expect(journal()).toMatchObject({
				cleaned_at_ms: null,
				cleanup_attempted_at_ms: graceEnds - 859,
			})
			expect(counts()).toEqual([4, 1, 1, 0])
			expect(
				sqlite
					.prepare(
						'SELECT SUM(cleanup_attempts) AS attempts FROM org_transfer_staged_resources',
					)
					.get(),
			).toEqual({ attempts: 0 })
			expect([...store.keys()]).toEqual(['canonical', ...keys])
			await tick(graceEnds - 859 + 300_000)
			expect(journal().cleaned_at_ms).toBe(graceEnds - 859 + 300_000)
		}
		expect(counts()).toEqual([0, 0, 0, 0])
		expect([...store.keys()]).toEqual(['canonical'])
	},
)

function plannedWith(
	first: CredentialSourceUsageScan,
	movedUseUnknown = false,
) {
	vi.mocked(runPackageTransfer).mockImplementation(
		async (input) =>
			({
				summary: {
					from: { id: 'from', slug: 'source' },
					scope: {
						credential_transfer: {
							credentials: input.credentialIds!.map((id) => ({ id })),
						},
					},
				},
				fingerprint: 'combined',
				refusals: [],
				credentialUse: movedUseUnknown
					? { uses: [], warnings: [{ code: 'credential_use_unknown' }] }
					: null,
				credentialUseScan: first,
			}) as unknown as Awaited<ReturnType<typeof runPackageTransfer>>,
	)
}

test.each([{ packageIds: [] }, { packageIds: ['package'] }])(
	'a Files dry run checkpoints evidence and suppresses a refused fingerprint (%j)',
	async ({ packageIds }) => {
		vi.mocked(runPackageTransfer).mockResolvedValue({
			fingerprint: 'package-evidence',
			refusals: [],
			summary: { from: { id: 'from', slug: 'source' } },
		} as unknown as Awaited<ReturnType<typeof runPackageTransfer>>)
		const read = vi.fn(async () => 'page')
		const report = {
			items: 1,
			folders: 0,
			trash: 0,
			revisions: 0,
			bytes: 0,
			shares_mapped: 0,
			restrictions: 0,
			links_aliased: 0,
			signed_urls_to_remint: 'Remint signed URLs.',
			pending_invites: 0,
			refusals: [],
		}
		vi.mocked(reviewFilesInventory).mockImplementation(
			async ({ checkpoint }) => {
				await checkpoint('Files evidence test page', read)
				return {
					fingerprint: 'file-evidence',
					report,
					mappedGrantIds: [],
					itemIds: ['file'],
					ancestorIds: [],
					items: [],
					revisions: [],
					shareEvidence: [],
					targetQuota: 0,
					grantGuards: [],
					inviteGuards: [],
					roomBatches: [],
					checkpointReservations: {},
					cleanupSteps: 3,
				}
			},
		)
		const entry = new OrgTransferApplyWorkflow(
			{} as ExecutionContext,
			ownedEnv(),
		)
		const event = dryRunEvent()
		const selection = {
			...event,
			payload: { ...event.payload, packageIds, files: 'all' as const },
		}
		const { step } = cachingStep()
		const reviewed = await entry.run(selection, step)
		expect(reviewed).toMatchObject({
			outcome: 'complete',
			plan: {
				fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/u),
				files: report,
			},
		})
		expect(await entry.run(selection, step)).toEqual(reviewed)
		expect(read).toHaveBeenCalledTimes(1)
		vi.mocked(reviewFilesInventory).mockResolvedValueOnce({
			fingerprint: null,
			report,
			mappedGrantIds: [],
			itemIds: ['file'],
			ancestorIds: [],
			items: [],
			revisions: [],
			shareEvidence: [],
			targetQuota: 0,
			grantGuards: [],
			inviteGuards: [],
			roomBatches: [],
			checkpointReservations: {},
			cleanupSteps: 3,
		})
		expect(await entry.run(selection, cachingStep().step)).toMatchObject({
			outcome: 'refused',
			plan: { fingerprint: '', files: report },
		})
	},
)

test('a combined dry-run job plans credentials and pages the credential-use scan in durable steps', async () => {
	vi.mocked(scanCredentialSourceUsage).mockReset()
	vi.mocked(scanCredentialSourceUsage)
		.mockResolvedValueOnce(usagePage('package-e'))
		.mockResolvedValueOnce(usagePage(null, { scanned: 1 }))
	plannedWith(usagePage('package-c'))
	const { step, steps } = cachingStep()
	const entry = new OrgTransferApplyWorkflow({} as ExecutionContext, ownedEnv())
	const result = await entry.run(combinedDryRun(), step)
	expect(runPackageTransfer).toHaveBeenLastCalledWith(
		expect.objectContaining({
			credentialIds: ['credential'],
			dryRunJobId: 'job',
			mode: 'dry-run',
		}),
	)
	expect(vi.mocked(scanCredentialSourceUsage).mock.calls).toEqual([
		[
			expect.objectContaining({
				cursor: 'package-c',
				credentialIds: new Set(['credential']),
				packageIds: new Set(['package']),
				budget: workflowCredentialUseBudget,
				maxPackages: workflowCredentialUsePageSize,
			}),
		],
		[
			expect.objectContaining({
				cursor: 'package-e',
				budget: workflowCredentialUseBudget,
				maxPackages: workflowCredentialUsePageSize,
			}),
		],
	])
	expect(result).toMatchObject({
		outcome: 'complete',
		plan: { fingerprint: 'combined', credentialUseScan: null },
		credential_use_scan: {
			pages: 3,
			scanned: 5,
			next_cursor: null,
			refusals: [],
		},
	})
	expect(steps.get('credential use page 2')).toMatchObject({ digests: [] })
	// A replay resumes from the recorded pages without rescanning.
	expect(await entry.run(combinedDryRun(), step)).toMatchObject({
		credential_use_scan: { pages: 3, scanned: 5 },
	})
	expect(scanCredentialSourceUsage).toHaveBeenCalledTimes(2)
})

test('credential-use checkpoints allow the caller-scope and lead-package budgets', async () => {
	plannedWith(usagePage(null))
	const plan = vi.mocked(runPackageTransfer).getMockImplementation()!
	vi.mocked(runPackageTransfer).mockImplementationOnce(async (input) => {
		const background = input.background!
		await background.checkpoint!('stage release', async () => true)
		await background.credentialUseCheckpoint!(
			'initial credential use page',
			async () => true,
		)
		await background.credentialUseCheckpoint!(
			'moved credential use page 1',
			async () => true,
		)
		return plan(input)
	})
	const checkpointTimeouts = new Map<string, unknown>()
	const step = {
		do: async (
			name: string,
			config: { timeout?: unknown },
			work: () => Promise<unknown>,
		) => {
			checkpointTimeouts.set(name, config.timeout)
			return work()
		},
	} as WorkflowStep
	const entry = new OrgTransferApplyWorkflow({} as ExecutionContext, ownedEnv())
	expect(await entry.run(combinedDryRun(), step)).toMatchObject({
		outcome: 'complete',
	})
	expect(checkpointTimeouts.get('stage release')).toBe('2 minutes')
	expect(checkpointTimeouts.get('initial credential use page')).toBe(
		'3 minutes',
	)
	expect(checkpointTimeouts.get('moved credential use page 1')).toBe(
		'3 minutes',
	)
})

test('a combined dry-run job refuses on a use found on a later page', async () => {
	vi.mocked(scanCredentialSourceUsage).mockReset()
	const use = {
		code: 'credential_used_in_source',
		message: 'A staying package uses the credential.',
		table: 'saved_packages',
		subject: 'package-d',
	} as const
	vi.mocked(scanCredentialSourceUsage).mockResolvedValueOnce(
		usagePage(null, {
			blockers: [use],
			source_users: [
				{ credential: 'credential', kind: 'code', subject: 'package-d' },
			],
		}),
	)
	plannedWith(usagePage('package-c'))
	const entry = new OrgTransferApplyWorkflow({} as ExecutionContext, ownedEnv())
	expect(
		await entry.run(combinedDryRun('package-a'), cachingStep().step),
	).toMatchObject({
		outcome: 'refused',
		credential_use_scan: {
			pages: 2,
			source_users: [expect.objectContaining({ subject: 'package-d' })],
			refusals: [use],
		},
	})
	expect(runPackageTransfer).toHaveBeenLastCalledWith(
		expect.objectContaining({ credentialUseCursor: 'package-a' }),
	)
})

test('apply scans beyond 4000 staying packages without widening credential pages', async () => {
	const total = 4_001
	const blocker = {
		code: 'credential_used_in_source',
		message: 'The final staying package uses the credential.',
		table: 'saved_packages',
		subject: 'package-4000',
	} as const
	vi.mocked(scanCredentialSourceUsage).mockReset()
	vi.mocked(scanCredentialSourceUsage).mockImplementation(
		async ({ cursor, maxPackages }) => {
			expect(maxPackages).toBe(workflowCredentialUsePageSize)
			const offset = cursor === null ? 0 : Number(cursor)
			const end = Math.min(total, offset + maxPackages!)
			return usagePage(end === total ? null : String(end), {
				scanned: end - offset,
				cached: end - offset,
				blockers: end === total ? [blocker] : [],
			})
		},
	)
	plannedWith(usagePage(null))
	const { step, steps } = cachingStep()
	expect(
		await runOrgTransferApply({
			env: ownedEnv(),
			instanceId: 'job',
			payload: { ...combinedDryRun().payload, expectedFingerprint: 'combined' },
			step,
		}),
	).toMatchObject({
		outcome: 'refused',
		refusals: [blocker],
		scan: { pages: 501, scanned: total, cached: total },
	})
	expect(steps.has('apply')).toBe(false)
})

test('apply with a completed dry run and a disabled job with an expired claim proceeds to the scan', async () => {
	const expiredAt = '2026-10-05T00:00:00.000Z'
	listJobsForUser.mockResolvedValueOnce([
		{
			id: 'fixture-job',
			record: { sourceId: 'moving-source' },
			enabled: 0,
			claim_token: 'lost-claim',
			lease_expires_at: expiredAt,
		},
	])
	const blocker = {
		code: 'credential_used_in_source',
		message: 'A staying package uses the credential.',
	} as const
	vi.mocked(scanCredentialSourceUsage).mockResolvedValueOnce(
		usagePage(null, { blockers: [blocker] }),
	)
	const transfer = vi.fn<typeof runPackageTransfer>()
	const { step, steps } = cachingStep()
	expect(
		await runOrgTransferApply({
			env: ownedEnv(),
			instanceId: 'job',
			payload: {
				...combinedDryRun().payload,
				expectedFingerprint: 'combined',
				dryRunJobId: 'completed',
			},
			step,
			transfer,
			nowMs: () => Date.parse(expiredAt),
		}),
	).toMatchObject({ outcome: 'refused', refusals: [blocker] })
	expect(steps.has('apply')).toBe(false)
	expect(transfer).not.toHaveBeenCalled()
})

test.each([
	{ claim_token: 'fixture-claim' },
	{ claim_token: 'lost-claim', lease_expires_at: '2026-10-05T00:00:00.000Z' },
	{ claim_token: null, retry_scheduled_for: '2026-10-05T00:00:00.000Z' },
])(
	'an unsettled runnable job refuses before the credential scan (%j)',
	async (pending) => {
		listJobsForUser.mockResolvedValueOnce([
			{
				id: 'fixture-job',
				record: { sourceId: 'moving-source' },
				enabled: 1,
				...pending,
			},
		])
		const { step, steps } = cachingStep()
		const transfer = vi.fn<typeof runPackageTransfer>()
		expect(
			await runOrgTransferApply({
				env: ownedEnv(),
				instanceId: 'job',
				payload: {
					...combinedDryRun().payload,
					expectedFingerprint: 'combined',
					dryRunJobId: 'completed',
				},
				step,
				transfer,
				nowMs: () => Date.parse('2026-10-05T00:10:00.000Z'),
			}),
		).toMatchObject({
			outcome: 'refused',
			refusals: [
				{ code: 'job_running', message: 'Job fixture-job is running; retry.' },
			],
			scan: { pages: 0 },
		})
		expect([...steps.keys()]).toEqual(['plan'])
		expect(transfer).not.toHaveBeenCalled()
	},
)

test.each([13, 103])(
	'apply rechecks %i staying packages with one metadata page in flight',
	async (total) => {
		const packageIds = Array.from(
			{ length: 9 },
			(_, index) => `moving-${index}`,
		)
		const credentialIds = Array.from(
			{ length: 11 },
			(_, index) => `credential-${index}`,
		)
		const metadataBytes = 256 * 1024
		let pendingBytes = 0
		let peakPendingBytes = 0
		const blocker = {
			code: 'credential_used_in_source',
			message: 'A changed package uses the credential.',
		} as const
		const scan = vi.mocked(scanCredentialSourceUsage)
		scan.mockReset()
		scan.mockImplementation(
			async ({
				cursor,
				digestsOnly,
				maxPackages,
				onlyPackageIds,
				packageIds: moving,
				credentialIds: credentials,
			}) => {
				expect([...moving]).toEqual(packageIds)
				expect([...credentials]).toEqual(credentialIds)
				expect(maxPackages).toBe(
					digestsOnly
						? applyCredentialDigestPageSize
						: onlyPackageIds
							? 1
							: workflowCredentialUsePageSize,
				)
				if (onlyPackageIds) {
					expect([...onlyPackageIds]).toEqual([`package-${total - 1}`])
					return usagePage(null, { blockers: [blocker] })
				}
				const start = Number(cursor ?? 0)
				const end = Math.min(total, start + maxPackages!)
				if (digestsOnly) {
					const metadata = new Uint8Array((end - start) * metadataBytes)
					pendingBytes += metadata.byteLength
					peakPendingBytes = Math.max(pendingBytes, peakPendingBytes)
					await Promise.resolve()
					pendingBytes -= metadata.byteLength
				}
				return usagePage(end < total ? String(end) : null, {
					scanned: end - start,
					digests: Array.from({ length: end - start }, (_, offset) => {
						const id = start + offset
						return [
							`package-${id}`,
							digestsOnly && id === total - 1 ? 'changed' : 'reviewed',
						]
					}),
				})
			},
		)
		const transfer = vi.fn<typeof runPackageTransfer>().mockImplementation(
			async ({ applyGate }) =>
				({
					outcome: 'refused',
					applied: false,
					fingerprint: 'combined',
					refusals: await applyGate!(),
					failure: null,
					backupKey: null,
					postCommitWarnings: [],
					mcpConnections: [],
				}) as unknown as Awaited<ReturnType<typeof runPackageTransfer>>,
		)
		expect(
			await runOrgTransferApply({
				env: ownedEnv(),
				instanceId: 'job',
				payload: {
					...combinedDryRun().payload,
					packageIds,
					credentialIds,
					expectedFingerprint: 'combined',
					dryRunJobId: 'completed',
				},
				step: cachingStep().step,
				transfer,
			}),
		).toMatchObject({
			outcome: 'refused',
			refusals: [blocker],
			scan: { scanned: total, rechecked: 1 },
		})
		expect(scan.mock.calls.filter(([page]) => page.digestsOnly)).toHaveLength(
			Math.ceil(total / applyCredentialDigestPageSize),
		)
		expect(peakPendingBytes).toBe(applyCredentialDigestPageSize * metadataBytes)
		expect(pendingBytes).toBe(0)
	},
)

test('a combined dry-run job stops paging when the scan stalls and reports it unscanned', async () => {
	vi.mocked(scanCredentialSourceUsage).mockReset()
	vi.mocked(scanCredentialSourceUsage).mockResolvedValue(usagePage('package-c'))
	plannedWith(usagePage('package-c'))
	const entry = new OrgTransferApplyWorkflow({} as ExecutionContext, ownedEnv())
	expect(await entry.run(combinedDryRun(), cachingStep().step)).toMatchObject({
		outcome: 'refused',
		reason: expect.stringContaining('Incomplete scan evidence'),
		credential_use_scan: {
			pages: 2,
			next_cursor: 'package-c',
			refusals: [
				expect.objectContaining({
					code: 'credential_use_unscanned',
					message: expect.stringContaining('made no progress'),
				}),
			],
		},
	})
	expect(scanCredentialSourceUsage).toHaveBeenCalledOnce()
})

test.each([
	{
		lookupFails: false,
		previousPackage: 'previous-package',
		expected: 'looked-up-package',
	},
	{
		lookupFails: true,
		previousPackage: 'previous-package',
		expected: 'previous-package',
	},
	{ lookupFails: true, previousPackage: null, expected: 'package-c' },
])(
	'caller-scope refusal names $expected even when the package lookup fails: $lookupFails',
	async ({ lookupFails, previousPackage, expected }) => {
		const cursor = 'package-c'
		const readPackage = vi.fn(async () => {
			if (lookupFails) throw new Error('fixture D1 lookup failed')
			return { name: 'looked-up-package' }
		})
		plannedWith(
			usagePage(cursor, {
				stopped_at: previousPackage
					? { package_id: cursor, package: previousPackage, reason: 'budget' }
					: null,
			}),
		)
		vi.mocked(scanCredentialSourceUsage).mockResolvedValueOnce(
			usagePage(cursor, {
				stopped_at: {
					package_id: cursor,
					package: cursor,
					reason: callerScopesDeferredReason,
				},
			}),
		)
		const entry = new OrgTransferApplyWorkflow(
			{} as ExecutionContext,
			ownedEnv(readPackage),
		)
		expect(await entry.run(combinedDryRun(), cachingStep().step)).toMatchObject(
			{
				outcome: 'refused',
				reason: expect.stringContaining(
					`Incomplete scan evidence: credential caller scopes could not be determined for ${expected}`,
				),
				credential_use_scan: {
					next_cursor: cursor,
					stopped_at: { package_id: cursor, package: expected },
					refusals: [{ code: 'credential_use_unscanned', subject: expected }],
				},
			},
		)
		expect(readPackage).toHaveBeenCalledOnce()
	},
)

test('background dry run folds durable source reference pages and refuses a stalled scan', async () => {
	const scan = vi.mocked(scanPackageTransferSourceReferences)
	const reference = {
		importer_id: 'importer',
		importer: '@source/importer',
		package_id: 'package',
		package: '@source/package',
	}
	const page = {
		scanned: 2,
		next_cursor: 'cursor',
		references: [reference],
		warnings: [],
	}
	scan.mockClear()
	scan
		.mockResolvedValueOnce(page)
		.mockResolvedValueOnce({ ...page, next_cursor: null })
	plannedWith(usagePage(null))
	const entry = new OrgTransferApplyWorkflow({} as ExecutionContext, ownedEnv())
	const { step, steps } = cachingStep()
	const result = {
		outcome: 'complete',
		plan: {
			sourceReferenceScan: {
				scanned: 4,
				next_cursor: null,
				references: [reference],
			},
		},
	}
	expect(await entry.run(combinedDryRun(), step)).toMatchObject(result)
	expect(await entry.run(combinedDryRun(), step)).toMatchObject(result)
	expect(scan.mock.calls.map(([input]) => input.cursor)).toEqual([
		null,
		'cursor',
	])
	expect(steps.has('source reference page 2')).toBe(true)
	scan.mockResolvedValueOnce(page).mockResolvedValueOnce(page)
	expect(await entry.run(combinedDryRun(), cachingStep().step)).toMatchObject({
		outcome: 'refused',
		reason: 'Incomplete scan evidence: source reference scan did not finish.',
		plan: { sourceReferenceScan: { next_cursor: 'cursor' } },
	})
})

test('a background dry run is incomplete when a moved package has unknown credential use', async () => {
	plannedWith(usagePage(null), true)
	const entry = new OrgTransferApplyWorkflow({} as ExecutionContext, ownedEnv())
	expect(await entry.run(combinedDryRun(), cachingStep().step)).toMatchObject({
		outcome: 'refused',
		reason:
			'Incomplete scan evidence: credential use could not be fully determined.',
	})
})

test('oversized source reference pages replay by digest and refuse changed data', async () => {
	const { kv } = createMemoryKvNamespace()
	const env = { ...ownedEnv(), BUNDLE_ARTIFACTS_KV: kv }
	const scan = vi.mocked(scanPackageTransferSourceReferences)
	scan.mockClear()
	const references = Array.from({ length: 6000 }, (_, index) => ({
		importer_id: String(index),
		importer: '@source/importer',
		package_id: 'package',
		package: `@source/${'x'.repeat(100)}`,
	}))
	const page = { scanned: 600, next_cursor: null, references, warnings: [] }
	expect(JSON.stringify(page).length).toBeGreaterThan(1024 * 1024)
	scan.mockResolvedValueOnce(page)
	plannedWith(usagePage(null))
	const entry = new OrgTransferApplyWorkflow({} as ExecutionContext, env)
	const { step, steps } = cachingStep()
	for (let replay = 0; replay < 2; replay++) {
		expect(await entry.run(combinedDryRun(), step)).toMatchObject({
			outcome: 'complete',
			plan: { sourceReferenceScan: page },
		})
	}
	expect(scan).toHaveBeenCalledOnce()
	const checkpoint = steps.get('source reference page 1') as { key: string }
	expect(JSON.stringify(checkpoint).length).toBeLessThan(256)
	await kv.put(checkpoint.key, JSON.stringify('{}'))
	expect(await entry.run(combinedDryRun(), step)).toMatchObject({
		outcome: 'refused',
		reason:
			'Incomplete scan evidence: a source reference page is missing or changed.',
	})
})

function retryingStep() {
	return {
		do: async (
			_name: string,
			configOrWork: unknown,
			attempt?: () => Promise<unknown>,
		) => {
			const work = attempt ?? (configOrWork as () => Promise<unknown>)
			const limit = attempt
				? ((configOrWork as { retries?: { limit: number } }).retries?.limit ??
					0)
				: 0
			for (let tries = 0; ; tries++) {
				try {
					return await work()
				} catch (error) {
					if (tries >= limit) throw error
				}
			}
		},
	} as WorkflowStep
}

function deferredPage(cursor: string) {
	return usagePage(cursor, {
		scanned: 0,
		stopped_at: {
			package_id: cursor,
			package: cursor,
			reason: callerScopesDeferredReason,
		},
	})
}

test('a combined dry-run job retries a page whose caller scopes timed out', async () => {
	vi.mocked(scanCredentialSourceUsage).mockReset()
	vi.mocked(scanCredentialSourceUsage)
		.mockResolvedValueOnce(deferredPage('package-c'))
		.mockResolvedValueOnce(usagePage(null, { scanned: 1 }))
	plannedWith(usagePage('package-c'))
	const entry = new OrgTransferApplyWorkflow({} as ExecutionContext, ownedEnv())
	expect(await entry.run(combinedDryRun(), retryingStep())).toMatchObject({
		outcome: 'complete',
		credential_use_scan: { pages: 2, scanned: 3, next_cursor: null },
	})
	expect(scanCredentialSourceUsage).toHaveBeenCalledTimes(2)
})

test('a combined dry-run job reports caller scopes that keep timing out as transient', async () => {
	vi.mocked(scanCredentialSourceUsage).mockReset()
	vi.mocked(scanCredentialSourceUsage).mockResolvedValue(
		deferredPage('package-c'),
	)
	plannedWith(usagePage('package-c'))
	const entry = new OrgTransferApplyWorkflow({} as ExecutionContext, ownedEnv())
	expect(await entry.run(combinedDryRun(), retryingStep())).toMatchObject({
		outcome: 'refused',
		credential_use_scan: {
			next_cursor: 'package-c',
			refusals: [
				expect.objectContaining({
					code: 'credential_use_unscanned',
					message: expect.stringContaining('This is transient'),
				}),
			],
		},
	})
	expect(scanCredentialSourceUsage).toHaveBeenCalledTimes(4)
})
