import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { CommunityActionError } from '#worker/community/errors.ts'
import {
	buildPublishedPublishChecksKvKey,
	publishChecksVersion,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import type * as EntitySourcesModule from '#worker/repo/entity-sources.ts'
import type * as HeldForApprovalNoticeModule from '#mcp/capabilities/packages/held-for-approval-publish-status.ts'
import { entitySourcesTableSql } from '#worker/repo/entity-sources-test-schema.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { SessionPublishFinalization } from '#worker/repo/session-publish-finalization.ts'

const mockModule = vi.hoisted(() => ({
	servingLegacyMigrationPublishFields: vi.fn(
		async (_input: unknown): Promise<Record<string, unknown>> => ({}),
	),
	repoSessionRpc: vi.fn(),
	getMcpUserPackageScope: vi.fn(),
	rebuildPublishedPackageArtifactsViaRepoSession: vi.fn(),
	getEntitySourceByIdForUser: vi.fn(),
	getRepoSessionById: vi.fn(),
	absorbCommunityForkUpstream: vi.fn(),
	validateCommunityForkPublishAbsorb: vi.fn(),
	openPackageMergeRequest: vi.fn(),
	getSavedPackageById: vi.fn(),
	refreshSavedPackageProjection: vi.fn(),
	loadHeldForApprovalPublishStatus: vi.fn(),
	listPublishedBundleArtifactProvenance: vi.fn(),
	advanceServingCommit: vi.fn(),
	readPublishGitNoteFromArtifactsRepo: vi.fn(),
}))

vi.mock(
	'#worker/credentials/legacy-migration-approvals.ts',
	async (original) => ({
		...(await original<
			typeof import('#worker/credentials/legacy-migration-approvals.ts')
		>()),
		servingLegacyMigrationPublishFields:
			mockModule.servingLegacyMigrationPublishFields,
	}),
)

vi.mock('#worker/repo/publish-git-notes.ts', async (importOriginal) => ({
	...(await importOriginal<object>()),
	readPublishGitNoteFromArtifactsRepo:
		mockModule.readPublishGitNoteFromArtifactsRepo,
}))

vi.mock('#worker/repo/published-bundle-artifacts-repo.ts', () => ({
	listPublishedBundleArtifactProvenance:
		mockModule.listPublishedBundleArtifactProvenance,
}))

vi.mock('#worker/package-capabilities/serving-commit-advance.ts', () => ({
	advanceServingCommit: mockModule.advanceServingCommit,
}))

vi.mock('#worker/package-registry/service.ts', () => ({
	refreshSavedPackageProjection: (...args: Array<unknown>) =>
		mockModule.refreshSavedPackageProjection(...args),
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: (...args: Array<unknown>) =>
		mockModule.getSavedPackageById(...args),
}))

vi.mock('#worker/package-capabilities/package-merge-requests.ts', () => ({
	openPackageMergeRequest: (...args: Array<unknown>) =>
		mockModule.openPackageMergeRequest(...args),
}))

vi.mock('#worker/repo/repo-session-rpc.ts', () => ({
	repoSessionRpc: (...args: Array<unknown>) =>
		mockModule.repoSessionRpc(...args),
}))

vi.mock('#worker/package-registry/user-scope.ts', () => ({
	getMcpUserPackageScope: (...args: Array<unknown>) =>
		mockModule.getMcpUserPackageScope(...args),
}))

vi.mock('./package-artifact-rebuild.ts', () => ({
	rebuildPublishedPackageArtifactsViaRepoSession: (...args: Array<unknown>) =>
		mockModule.rebuildPublishedPackageArtifactsViaRepoSession(...args),
}))

vi.mock('#worker/repo/entity-sources.ts', async (importOriginal) => ({
	...(await importOriginal<typeof EntitySourcesModule>()),
	getEntitySourceByIdForUser: (...args: Array<unknown>) =>
		mockModule.getEntitySourceByIdForUser(...args),
}))

vi.mock('#worker/repo/repo-sessions.ts', () => ({
	getRepoSessionById: (...args: Array<unknown>) =>
		mockModule.getRepoSessionById(...args),
}))

vi.mock('#worker/community/service.ts', () => ({
	absorbCommunityForkUpstream: (...args: Array<unknown>) =>
		mockModule.absorbCommunityForkUpstream(...args),
	validateCommunityForkPublishAbsorb: (...args: Array<unknown>) =>
		mockModule.validateCommunityForkPublishAbsorb(...args),
}))

vi.mock(
	'#mcp/capabilities/packages/held-for-approval-publish-status.ts',
	async (importOriginal) => ({
		...(await importOriginal<typeof HeldForApprovalNoticeModule>()),
		loadHeldForApprovalPublishStatus: (...args: Array<unknown>) =>
			mockModule.loadHeldForApprovalPublishStatus(...args),
		loadAppAccessApprovalNotice: async () => null,
	}),
)

const { repoPublishSessionCapability } =
	await import('./repo-publish-session.ts')

function createCtx() {
	return {
		env: { APP_DB: {} } as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			user: {
				userId: personIdFromStored('user-1'),
				email: 'user@test.invalid',
				displayName: 'User',
				username: 'user',
			},
			baseUrl: 'https://kody.test',
		}),
	}
}

function resetMocks() {
	for (const fn of Object.values(mockModule)) {
		fn.mockReset()
	}
	mockModule.getMcpUserPackageScope.mockResolvedValue('user')
	mockModule.listPublishedBundleArtifactProvenance.mockResolvedValue([])
	mockModule.rebuildPublishedPackageArtifactsViaRepoSession.mockResolvedValue(
		undefined,
	)
	mockModule.getRepoSessionById.mockResolvedValue({
		id: 'session-1',
		user_id: ownerIdFromStored('user-1'),
		source_id: 'source-1',
	})
	mockModule.getEntitySourceByIdForUser.mockResolvedValue({
		id: 'source-1',
		user_id: ownerIdFromStored('user-1'),
		entity_kind: 'package',
		entity_id: 'package-1',
		published_commit: 'commit-1',
		serving_commit: 'commit-1',
	})
	mockModule.absorbCommunityForkUpstream.mockResolvedValue(undefined)
	mockModule.validateCommunityForkPublishAbsorb.mockResolvedValue(null)
	mockModule.getSavedPackageById.mockResolvedValue({
		id: 'package-1',
		kodyId: 'demo',
	})
	mockModule.loadHeldForApprovalPublishStatus.mockResolvedValue(null)
	mockModule.repoSessionRpc.mockReturnValue({
		finishPackagePublish: vi.fn(async () => ({ state: 'published' })),
		getSessionInfo: vi.fn(async () => ({
			entity_type: 'package',
			source_id: 'source-1',
		})),
		publishSession: vi.fn(async () => ({
			status: 'ok',
			sessionId: 'session-1',
			publishedCommit: 'commit-1',
			message: 'Published session to repo-artifacts-1.',
		})),
	})
}

function finalizationStorage() {
	const values = new Map<string, unknown>()
	const storage = {
		get: async (key: string) => values.get(key),
		put: async (key: string, value: unknown) => {
			values.set(key, value)
		},
		setAlarm: vi.fn(async (_when: number) => {}),
		deleteAlarm: vi.fn(async () => {}),
		deleteAll: async () => values.clear(),
		transaction: async <T>(run: (tx: unknown) => Promise<T>) =>
			await run(storage),
	}
	return {
		storage: storage as unknown as DurableObjectStorage,
		setAlarm: storage.setAlarm,
	}
}

const finalizationInput = {
	sessionId: 'session-1',
	userId: ownerIdFromStored('user-1'),
	sourceId: 'source-1',
	packageId: 'package-1',
	commit: 'commit-new',
	startedAt: '2026-12-08T03:04:00.000Z',
}

async function adoptablePublish(db = {} as D1Database) {
	resetMocks()
	const { storage, setAlarm } = finalizationStorage()
	const { kv } = createMemoryKvNamespace()
	const env = { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env
	const close = vi.fn(async () => {})
	const wake = () => new SessionPublishFinalization(storage, env, close)
	const source = {
		entity_kind: 'package',
		entity_id: finalizationInput.packageId,
		repo_id: 'repo-1',
		published_commit: 'commit-new',
		serving_commit: 'commit-old',
	}
	mockModule.getEntitySourceByIdForUser.mockResolvedValue(source)
	const note = mockModule.readPublishGitNoteFromArtifactsRepo
	const seal = (publishedAttempt?: number) =>
		kv.put(
			buildPublishedPublishChecksKvKey({
				sourceId: finalizationInput.sourceId,
				publishedCommit: 'commit-new',
			}),
			JSON.stringify({ version: publishChecksVersion, publishedAttempt }),
		)
	const input = {
		...finalizationInput,
		expectedSealedCommit: 'commit-new',
		expectedPriorServingCommit: 'commit-old',
		dryRun: false,
	}
	return { wake, storage, setAlarm, close, source, note, seal, input }
}

test('admin adoption refuses mismatched revisions or missing publish evidence and dry run never schedules', async () => {
	const { wake, setAlarm, note, seal, input } = await adoptablePublish()
	await expect(
		wake().adopt({ ...input, expectedSealedCommit: 'other' }),
	).resolves.toMatchObject({
		outcome: 'refused',
		reason: expect.stringContaining('published commit'),
	})
	await expect(
		wake().adopt({ ...input, expectedPriorServingCommit: 'other' }),
	).resolves.toMatchObject({
		outcome: 'refused',
		reason: expect.stringContaining('serving commit'),
	})
	await expect(wake().adopt(input)).resolves.toMatchObject({
		outcome: 'refused',
		reason: expect.stringContaining('seal'),
	})
	await seal()
	note.mockResolvedValue({ found: false })
	await expect(wake().adopt(input)).resolves.toMatchObject({
		outcome: 'refused',
		reason: expect.stringContaining('publish note'),
	})
	note.mockResolvedValue({ found: true })
	await expect(wake().adopt({ ...input, dryRun: true })).resolves.toEqual({
		outcome: 'would_schedule',
	})
	expect(setAlarm).not.toHaveBeenCalled()
	expect(await wake().status()).toBeNull()
})

test.each([true, false])(
	'adopted job reconciliation retries after promotion (recovers: %s)',
	async (recovers) => {
		vi.useFakeTimers()
		const log = vi.spyOn(console, 'info')
		try {
			const { wake, setAlarm, close, source, note, seal, input } =
				await adoptablePublish()
			await seal()
			note.mockResolvedValue({ found: true })
			const rebuild = mockModule.rebuildPublishedPackageArtifactsViaRepoSession
			rebuild.mockResolvedValue({ rebuiltTargetCount: 8 })
			const advance = mockModule.advanceServingCommit
			advance.mockImplementation(async () => {
				source.serving_commit = 'commit-new'
				throw new Error('job sync unavailable')
			})
			if (recovers) {
				advance
					.mockImplementationOnce(async () => {
						source.serving_commit = 'commit-new'
						throw new Error('job sync unavailable')
					})
					.mockResolvedValueOnce(true)
			}
			expect(await wake().adopt(input)).toEqual({ outcome: 'scheduled' })
			await wake().alarm()
			expect(rebuild).toHaveBeenCalledWith(
				expect.objectContaining({
					publishedCommit: 'commit-new',
					deferServingAdvance: true,
				}),
			)
			expect(source.serving_commit).toBe('commit-old')
			await wake().alarm()
			expect(source.serving_commit).toBe('commit-new')
			expect(log).toHaveBeenCalledWith(
				expect.stringMatching(
					/repo-session-finalization-serving-or-job-reconciliation-incomplete.*job sync unavailable/,
				),
			)
			expect(await wake().status()).toMatchObject({ state: 'finalizing' })
			for (let n = 0; n < (recovers ? 1 : 3); n++) {
				await vi.advanceTimersByTimeAsync(
					setAlarm.mock.lastCall![0] - Date.now(),
				)
				await wake().alarm()
			}
			expect(rebuild).toHaveBeenCalledTimes(1)
			expect(close).not.toHaveBeenCalled()
			expect(advance).toHaveBeenCalledTimes(recovers ? 2 : 3)
			expect(await wake().adopt({ ...input, dryRun: true })).toMatchObject({
				outcome: 'tracked',
				status: recovers
					? { state: 'published' }
					: {
							state: 'finalization_failed',
							error_message: expect.stringContaining(
								'job reconciliation failed',
							),
						},
			})
		} finally {
			log.mockRestore()
			vi.useRealTimers()
		}
	},
)

test('a wave completing after purge cannot restore the record or alarm', async () => {
	const { wake, storage, setAlarm, note, seal, input } =
		await adoptablePublish()
	const finalization = wake()
	await seal()
	note.mockResolvedValue({ found: true })
	const entered = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	const rebuild = mockModule.rebuildPublishedPackageArtifactsViaRepoSession
	rebuild.mockImplementation(async () => {
		entered.resolve()
		await release.promise
		return { rebuiltTargetCount: 8 }
	})

	await finalization.adopt(input)
	const alarm = finalization.alarm()
	await entered.promise
	finalization.stopForPurge()
	await storage.deleteAll()
	await storage.deleteAlarm()
	setAlarm.mockClear()
	release.resolve()
	await alarm

	expect(await wake().status()).toBeNull()
	expect(setAlarm).not.toHaveBeenCalled()
})

test.each([null, 'commit-new', 'commit-other'])(
	'adoption only restores metadata when the expected prior revision serves with no competing held revision (%s)',
	async (held) => {
		vi.useFakeTimers()
		try {
			using sqlite = new DatabaseSync(':memory:')
			sqlite.exec(entitySourcesTableSql)
			const { wake, setAlarm, seal, note, input } = await adoptablePublish(
				createD1FromSqlite(sqlite),
			)
			sqlite
				.prepare(
					`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, serving_commit, created_at, updated_at)
				VALUES (?, ?, 'package', ?, 'repo-1', 'commit-new', 'commit-old', '2026-11-01', '2026-11-01')`,
				)
				.run(input.sourceId, input.userId, input.packageId)
			const real = await vi.importActual<typeof EntitySourcesModule>(
				'#worker/repo/entity-sources.ts',
			)
			mockModule.getEntitySourceByIdForUser.mockImplementation(
				real.getEntitySourceByIdForUser,
			)
			await seal()
			note.mockResolvedValue({ found: true })
			mockModule.rebuildPublishedPackageArtifactsViaRepoSession.mockResolvedValue(
				{ rebuiltTargetCount: 8 },
			)
			mockModule.advanceServingCommit.mockRejectedValue(
				new Error('Job limit exceeded'),
			)
			expect(await wake().adopt(input)).toEqual({ outcome: 'scheduled' })
			await wake().alarm()
			await wake().alarm()
			for (let n = 0; n < 3; n++) {
				if (n === 2)
					sqlite.prepare('UPDATE entity_sources SET held_commit = ?').run(held)
				await vi.advanceTimersByTimeAsync(
					setAlarm.mock.lastCall![0] - Date.now(),
				)
				await wake().alarm()
			}
			expect(await wake().status()).toMatchObject({
				state: 'finalization_failed',
			})
			expect(
				await real.getEntitySourceByIdForUser(createD1FromSqlite(sqlite), {
					id: input.sourceId,
					userId: input.userId,
				}),
			).toMatchObject({
				published_commit: held ? 'commit-new' : 'commit-old',
				serving_commit: 'commit-old',
				held_commit: held,
			})
			expect(mockModule.refreshSavedPackageProjection).toHaveBeenCalledTimes(
				held ? 0 : 1,
			)
		} finally {
			vi.useRealTimers()
		}
	},
)

test.each([false, true])(
	'interrupted adoption rollback resumes only for the same publish attempt (superseded: %s)',
	async (superseded) => {
		vi.useFakeTimers()
		const release = Promise.withResolvers<void>()
		try {
			using sqlite = new DatabaseSync(':memory:')
			sqlite.exec(entitySourcesTableSql)
			const db = createD1FromSqlite(sqlite)
			const { wake, setAlarm, seal, note, input } = await adoptablePublish(db)
			sqlite
				.prepare(
					`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, serving_commit, published_attempt, created_at, updated_at)
				VALUES (?, ?, 'package', ?, 'repo-1', 'commit-new', 'commit-old', 5, '2026-11-01', '2026-11-01')`,
				)
				.run(input.sourceId, input.userId, input.packageId)
			const real = await vi.importActual<typeof EntitySourcesModule>(
				'#worker/repo/entity-sources.ts',
			)
			mockModule.getEntitySourceByIdForUser.mockImplementation(
				real.getEntitySourceByIdForUser,
			)
			await seal(3)
			await expect(wake().adopt(input)).resolves.toMatchObject({
				outcome: 'refused',
				reason: expect.stringContaining('no current publish seal'),
			})
			expect(setAlarm).not.toHaveBeenCalled()
			await seal(5)
			note.mockResolvedValue({ found: true })
			mockModule.rebuildPublishedPackageArtifactsViaRepoSession.mockResolvedValue(
				{ rebuiltTargetCount: 8 },
			)
			mockModule.advanceServingCommit.mockRejectedValue(
				new Error('Job limit exceeded'),
			)
			const entered = Promise.withResolvers<void>()
			const refresh = mockModule.refreshSavedPackageProjection
			refresh.mockImplementationOnce(async () => {
				entered.resolve()
				await release.promise
			})
			await wake().adopt(input)
			await wake().alarm()
			await wake().alarm()
			for (let n = 0; n < 2; n++) {
				await vi.advanceTimersByTimeAsync(
					setAlarm.mock.lastCall![0] - Date.now(),
				)
				await wake().alarm()
			}
			await vi.advanceTimersByTimeAsync(setAlarm.mock.lastCall![0] - Date.now())
			const interrupted = wake().alarm()
			try {
				await Promise.race([entered.promise, interrupted])
				expect(refresh).toHaveBeenCalledTimes(1)
				expect(
					await real.getEntitySourceByIdForUser(db, {
						id: input.sourceId,
						userId: input.userId,
					}),
				).toMatchObject({
					published_commit: 'commit-old',
					serving_commit: 'commit-old',
					published_attempt: 5,
				})
				if (superseded)
					sqlite
						.prepare('UPDATE entity_sources SET published_attempt = 6')
						.run()
				await vi.advanceTimersByTimeAsync(
					setAlarm.mock.lastCall![0] - Date.now(),
				)
				await wake().alarm()
				expect(refresh).toHaveBeenCalledTimes(superseded ? 1 : 2)
				expect(await wake().status()).toMatchObject({
					state: 'finalization_failed',
				})
			} finally {
				release.resolve()
				await interrupted
			}
		} finally {
			vi.useRealTimers()
		}
	},
)

test('provenance outages rearm the alarm without consuming rebuild attempts', async () => {
	vi.useFakeTimers()
	try {
		resetMocks()
		const { storage, setAlarm } = finalizationStorage()
		const { env } = createCtx()
		const close = vi.fn(async () => {})
		const wake = () => new SessionPublishFinalization(storage, env, close)
		const source = {
			published_commit: 'commit-new',
			serving_commit: 'commit-old',
		}
		mockModule.getEntitySourceByIdForUser.mockResolvedValue(source)
		const provenance = mockModule.listPublishedBundleArtifactProvenance
		const rebuild = mockModule.rebuildPublishedPackageArtifactsViaRepoSession
		provenance.mockRejectedValue(new Error('provenance unavailable'))
		await wake().schedule(finalizationInput)
		for (let attempt = 0; attempt < 7; attempt++) {
			setAlarm.mockClear()
			await wake().alarm()
			expect(await wake().status()).toMatchObject({ state: 'finalizing' })
			expect(setAlarm).toHaveBeenCalledWith(Date.now() + 150_000)
			await vi.advanceTimersByTimeAsync(150_000)
		}
		expect(rebuild).not.toHaveBeenCalled()
		provenance.mockResolvedValue([])
		rebuild.mockImplementationOnce(async () => {
			source.serving_commit = 'commit-new'
			return { rebuiltTargetCount: 1 }
		})
		await wake().alarm()
		expect(rebuild).toHaveBeenCalledTimes(1)
		expect(await wake().status()).toMatchObject({ state: 'published' })
	} finally {
		vi.useRealTimers()
	}
})

test('a dropped caller mid-wave leaves a lease and alarm that resume the remaining targets', async () => {
	vi.useFakeTimers()
	try {
		resetMocks()
		const { storage, setAlarm } = finalizationStorage()
		const { env } = createCtx()
		const close = vi.fn(async () => {})
		const first = new SessionPublishFinalization(storage, env, close)
		const source = {
			published_commit: 'commit-new',
			serving_commit: 'commit-old',
		}
		mockModule.getEntitySourceByIdForUser.mockResolvedValue(source)
		const rebuild = mockModule.rebuildPublishedPackageArtifactsViaRepoSession
		let abandonedSignal: AbortSignal | undefined
		rebuild.mockImplementationOnce(({ signal }: { signal: AbortSignal }) => {
			abandonedSignal = signal
			mockModule.listPublishedBundleArtifactProvenance.mockResolvedValue([{}])
			return new Promise(() => {})
		})
		await first.schedule(finalizationInput)
		const call = first.finish({
			...finalizationInput,
			publishedCommit: 'commit-new',
		})
		const caller = expect(
			withDeadline({ label: 'caller', timeoutMs: 1_000 }, () => call),
		).rejects.toThrow('caller exceeded its 1000ms deadline')
		await vi.advanceTimersByTimeAsync(1_000)
		await caller
		expect(await first.status()).toMatchObject({ state: 'finalizing' })
		expect(abandonedSignal?.aborted).toBe(false)
		await vi.advanceTimersByTimeAsync(119_000)
		expect((await call).state).toBe('finalizing')
		expect(abandonedSignal?.aborted).toBe(true)
		const bindOwner = vi.fn()
		const recovered = new SessionPublishFinalization(
			storage,
			env,
			close,
			bindOwner,
		)
		await recovered.alarm()
		expect(bindOwner).toHaveBeenCalledWith(finalizationInput.userId)
		expect(rebuild).toHaveBeenCalledTimes(1)
		const expiry = setAlarm.mock.lastCall![0]
		await vi.advanceTimersByTimeAsync(expiry - Date.now())
		for (let built = 2; built <= 4; built++) {
			rebuild.mockImplementationOnce(() => {
				mockModule.listPublishedBundleArtifactProvenance.mockResolvedValue(
					Array.from({ length: built }, () => ({})),
				)
				return new Promise(() => {})
			})
			const alarm = recovered.alarm()
			await vi.advanceTimersByTimeAsync(120_000)
			await alarm
			await vi.advanceTimersByTimeAsync(setAlarm.mock.lastCall![0] - Date.now())
		}
		rebuild.mockResolvedValueOnce({
			rebuiltTargetCount: 8,
			remainingTargetCount: 2,
		})
		rebuild.mockImplementationOnce(async () => {
			source.serving_commit = 'commit-new'
			return { rebuiltTargetCount: 2 }
		})
		await recovered.alarm()
		expect((await recovered.status())?.state).toBe('finalizing')
		await recovered.alarm()
		expect(await recovered.status()).toMatchObject({
			state: 'published',
			published_commit: 'commit-new',
		})
		expect(rebuild).toHaveBeenCalledTimes(6)
		expect(close).toHaveBeenCalledTimes(2)
		expect(rebuild).toHaveBeenLastCalledWith(
			expect.objectContaining({ maxTargets: 8, publishedCommit: 'commit-new' }),
		)
	} finally {
		vi.useRealTimers()
	}
})

test('successful repair-only waves reset attempts even when the artifact row count is unchanged', async () => {
	resetMocks()
	const { storage } = finalizationStorage()
	const { env } = createCtx()
	const close = async () => {}
	const wake = () => new SessionPublishFinalization(storage, env, close)
	const source = {
		published_commit: 'commit-new',
		serving_commit: 'commit-old',
	}
	mockModule.getEntitySourceByIdForUser.mockResolvedValue(source)
	mockModule.listPublishedBundleArtifactProvenance.mockResolvedValue(
		Array.from({ length: 33 }, () => ({})),
	)
	const rebuild = mockModule.rebuildPublishedPackageArtifactsViaRepoSession
	for (const remainingTargetCount of [25, 17, 9, 1]) {
		rebuild.mockResolvedValueOnce({
			rebuiltTargetCount: 8,
			remainingTargetCount,
		})
	}
	rebuild.mockImplementationOnce(async () => {
		source.serving_commit = 'commit-new'
		return { rebuiltTargetCount: 1 }
	})
	await wake().schedule(finalizationInput)
	for (let wave = 0; wave < 4; wave++) {
		await wake().alarm()
		expect(await wake().status()).toMatchObject({ state: 'finalizing' })
	}
	await wake().alarm()
	expect(rebuild).toHaveBeenCalledTimes(5)
	expect(await wake().status()).toMatchObject({ state: 'published' })
})

test('a repeatedly stalled finalizer stops with a durable reason and an untracked publish is ignored', async () => {
	vi.useFakeTimers()
	try {
		resetMocks()
		const { storage, setAlarm } = finalizationStorage()
		const ctx = createCtx()
		const sqlite = new DatabaseSync(':memory:')
		sqlite.exec(entitySourcesTableSql)
		const { kv } = createMemoryKvNamespace()
		ctx.env = {
			APP_DB: createD1FromSqlite(sqlite),
			BUNDLE_ARTIFACTS_KV: kv,
		} as Env
		mockModule.getEntitySourceByIdForUser.mockResolvedValue({
			published_commit: 'commit-new',
		})
		const close = async () => {}
		const finalization = new SessionPublishFinalization(storage, ctx.env, close)
		await finalization.alarm()
		expect(await finalization.status()).toBeNull()
		const rebuild = mockModule.rebuildPublishedPackageArtifactsViaRepoSession
		expect(rebuild).not.toHaveBeenCalled()
		rebuild.mockImplementation(() => new Promise(() => {}))
		await finalization.schedule(finalizationInput)
		for (let attempt = 0; attempt < 3; attempt++) {
			const wake = new SessionPublishFinalization(storage, ctx.env, close)
			const alarm = wake.alarm()
			await vi.advanceTimersByTimeAsync(120_000)
			await alarm
			await vi.advanceTimersByTimeAsync(setAlarm.mock.lastCall![0] - Date.now())
		}
		await new SessionPublishFinalization(storage, ctx.env, close).alarm()
		expect(await finalization.status()).toMatchObject({
			state: 'finalization_failed',
			error_message: expect.stringContaining('timed out after three attempts'),
		})
		expect(rebuild).toHaveBeenCalledTimes(3)
		await finalization.alarm()
		expect(rebuild).toHaveBeenCalledTimes(3)
	} finally {
		vi.useRealTimers()
	}
})

test('recovery closes the session, finishes interrupted promotion, and absorbs the saved fork pin once', async () => {
	vi.useFakeTimers()
	try {
		resetMocks()
		const { storage, setAlarm } = finalizationStorage()
		const { env } = createCtx()
		const close = vi.fn(async () => {})
		const source = {
			published_commit: 'commit-new',
			serving_commit: 'commit-old',
		}
		mockModule.getEntitySourceByIdForUser.mockResolvedValue(source)
		const original = new SessionPublishFinalization(storage, env, close)
		await original.schedule({
			...finalizationInput,
			absorbedUpstreamCommit: 'origin-head',
		})
		expect(close).not.toHaveBeenCalled()
		mockModule.rebuildPublishedPackageArtifactsViaRepoSession.mockImplementationOnce(
			() => {
				source.serving_commit = 'commit-new'
				return new Promise(() => {})
			},
		)
		const recover = () => new SessionPublishFinalization(storage, env, close)
		const interrupted = recover().alarm()
		await vi.advanceTimersByTimeAsync(120_000)
		await interrupted
		expect(close).toHaveBeenCalledTimes(1)
		expect(mockModule.absorbCommunityForkUpstream).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(setAlarm.mock.lastCall![0] - Date.now())
		const recovered = recover()
		await recovered.alarm()
		await expect(recovered.status()).resolves.toMatchObject({
			state: 'published',
		})
		expect(mockModule.advanceServingCommit).toHaveBeenCalledWith(
			expect.objectContaining({ commit: 'commit-new' }),
		)
		expect(mockModule.absorbCommunityForkUpstream).toHaveBeenCalledWith(
			expect.objectContaining({
				originCommit: 'origin-head',
				publishedRevision: { sourceId: 'source-1', commit: 'commit-new' },
			}),
		)
		await recover().alarm()
		expect(mockModule.absorbCommunityForkUpstream).toHaveBeenCalledTimes(1)
		expect(
			mockModule.rebuildPublishedPackageArtifactsViaRepoSession,
		).toHaveBeenCalledTimes(1)
	} finally {
		vi.useRealTimers()
	}
})

test('repoPublishSession keeps a successful publish when fork absorb fails and stays quiet for self-authored packages', async () => {
	const published = {
		status: 'ok',
		session_id: 'session-1',
		published_commit: 'commit-1',
		message: 'Published session to repo-artifacts-1.',
	}
	const cases = [
		{
			absorbError: new Error('origin listing is gone'),
			expected: {
				...published,
				notice:
					'Published, but the behind-upstream banner did not clear. Absorb the upstream commit separately if this revision is still current.',
			},
		},
		{
			absorbError: new CommunityActionError(
				'Package "demo" is self-authored and has no catalog entry to absorb.',
			),
			expected: published,
		},
	]
	for (const { absorbError, expected } of cases) {
		resetMocks()
		mockModule.absorbCommunityForkUpstream.mockRejectedValue(absorbError)
		const { storage } = finalizationStorage()
		const ctx = createCtx()
		const recovered = new SessionPublishFinalization(
			storage,
			ctx.env,
			async () => {},
		)
		await recovered.schedule({
			...finalizationInput,
			commit: 'commit-1',
			absorbedUpstreamCommit: 'origin-head',
		})
		const rpc = mockModule.repoSessionRpc()
		rpc.finishPackagePublish.mockImplementation(
			(request: Parameters<typeof recovered.finish>[0]) =>
				recovered.finish(request),
		)

		const result = await repoPublishSessionCapability.handler(
			{ session_id: 'session-1', absorbed_upstream_commit: 'origin-head' },
			ctx,
		)

		expect(result).toEqual(expected)
		expect(mockModule.absorbCommunityForkUpstream).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: ownerIdFromStored('user-1'),
				packageId: 'package-1',
				originCommit: 'origin-head',
			}),
		)
	}
})

test('repoPublishSession reports a held publish as held_for_approval, not ok', async () => {
	resetMocks()
	const held = {
		serving_commit: 'approved-commit',
		held_commit: 'commit-1',
		approval_url: 'https://kody.test/@user/demo/approve-capabilities',
		message: 'This publish is held for approval and is not live.',
	}
	mockModule.loadHeldForApprovalPublishStatus.mockResolvedValue(held)
	mockModule.getEntitySourceByIdForUser.mockResolvedValue({
		id: 'source-1',
		user_id: ownerIdFromStored('user-1'),
		entity_kind: 'package',
		entity_id: 'package-1',
		published_commit: 'commit-1',
		serving_commit: 'approved-commit',
		held_commit: 'commit-1',
	})

	const result = await repoPublishSessionCapability.handler(
		{ session_id: 'session-1' },
		createCtx(),
	)

	expect(result).toEqual({
		status: 'held_for_approval',
		session_id: 'session-1',
		published_commit: null,
		...held,
	})
	expect(mockModule.loadHeldForApprovalPublishStatus).toHaveBeenCalledWith(
		expect.objectContaining({ packageId: 'package-1', kodyId: 'demo' }),
	)
})

test('repoPublishSession reports restricted credential proof for the serving commit', async () => {
	resetMocks()
	const outcomes = [{ needKey: 'mail', outcome: 'bound', reason: null }]
	mockModule.servingLegacyMigrationPublishFields.mockResolvedValueOnce({
		legacy_credential_migration: outcomes,
	})
	const ctx = createCtx()
	await expect(
		repoPublishSessionCapability.handler({ session_id: 'session-1' }, ctx),
	).resolves.toMatchObject({
		status: 'ok',
		legacy_credential_migration: outcomes,
	})
	expect(mockModule.servingLegacyMigrationPublishFields).toHaveBeenCalledWith({
		env: ctx.env,
		orgId: 'user-1',
		packageId: 'package-1',
		commit: 'commit-1',
	})
})

test('repoPublishSession fails instead of reporting ok when the held state cannot be read', async () => {
	resetMocks()
	mockModule.loadHeldForApprovalPublishStatus.mockRejectedValueOnce(
		new Error('D1 unavailable'),
	)

	await expect(
		repoPublishSessionCapability.handler(
			{ session_id: 'session-1' },
			createCtx(),
		),
	).rejects.toThrow('D1 unavailable')
})

test('repoPublishSession opens a request for protected package changes', async () => {
	resetMocks()
	mockModule.getSavedPackageById.mockResolvedValue({
		id: 'package-1',
		kodyId: 'demo',
	})
	mockModule.openPackageMergeRequest.mockResolvedValue({
		id: 'mr-1',
	})
	const credentialNotice =
		'Legacy credential patterns remain in src/index.ts (line 3).'
	mockModule.repoSessionRpc.mockReturnValue({
		getSessionInfo: vi.fn(async () => ({
			entity_type: 'package',
			source_id: 'source-1',
		})),
		publishSession: vi.fn(async () => ({
			status: 'merge_request_ready',
			sessionId: 'session-1',
			publishedCommit: null,
			pendingCommit: 'commit-2',
			currentPublishedCommit: 'commit-1',
			packageId: 'package-1',
			packageName: '@user/demo',
			branch: 'changes/session-1',
			title: 'Changes from repo session',
			credentialNotice,
		})),
	})

	const result = await repoPublishSessionCapability.handler(
		{ session_id: 'session-1' },
		createCtx(),
	)

	expect(result).toMatchObject({
		status: 'merge_request_opened',
		pending_commit: 'commit-2',
		request_id: 'mr-1',
	})
	expect(result.message).toContain('merge request')
	expect(result.message).toContain(`\n\n${credentialNotice}`)
})

test('repoPublishSession passes the validated upstream commit to the protected merge request', async () => {
	resetMocks()
	mockModule.validateCommunityForkPublishAbsorb.mockResolvedValue(
		'upstream-pin',
	)
	mockModule.openPackageMergeRequest.mockResolvedValue({
		id: 'mr-1',
		absorbedUpstreamCommit: 'upstream-pin',
	})
	mockModule.repoSessionRpc.mockReturnValue({
		getSessionInfo: vi.fn(async () => ({
			entity_type: 'package',
			source_id: 'source-1',
		})),
		publishSession: vi.fn(async () => ({
			status: 'merge_request_ready',
			sessionId: 'session-1',
			pendingCommit: 'commit-1',
			currentPublishedCommit: 'commit-1',
			packageId: 'package-1',
			branch: 'changes/session-1',
			title: 'Changes from repo session',
		})),
	})

	const result = await repoPublishSessionCapability.handler(
		{ session_id: 'session-1', absorbed_upstream_commit: 'upstream-pin' },
		createCtx(),
	)

	expect(result).toMatchObject({
		status: 'merge_request_opened',
		pending_commit: 'commit-1',
		absorbed_upstream_commit: 'upstream-pin',
	})
	expect(result.message).toContain(
		'Merging will record upstream commit upstream-pin as absorbed.',
	)
	expect(mockModule.openPackageMergeRequest).toHaveBeenCalledWith(
		expect.objectContaining({ absorbedUpstreamCommit: 'upstream-pin' }),
	)
	expect(mockModule.absorbCommunityForkUpstream).not.toHaveBeenCalled()
})

test('repoPublishSession rejects an invalid upstream commit before pushing or opening a request', async () => {
	resetMocks()
	const error = new CommunityActionError(
		'Commit is not in the listing history.',
	)
	mockModule.validateCommunityForkPublishAbsorb.mockRejectedValue(error)
	const rpc = mockModule.repoSessionRpc()

	await expect(
		repoPublishSessionCapability.handler(
			{ session_id: 'session-1', absorbed_upstream_commit: 'invalid-commit' },
			createCtx(),
		),
	).rejects.toBe(error)

	expect(rpc.publishSession).not.toHaveBeenCalled()
	expect(mockModule.openPackageMergeRequest).not.toHaveBeenCalled()
})

test('repoPublishSession reports a compute-limit reset as a caller error naming the limit', async () => {
	const { McpCallerError } = await import('#worker/errors/caller-error.ts')
	const rawReset = new Error(
		'Durable Object exceeded its CPU time limit and was reset.',
	)
	const alreadyNamed =
		'This publish exceeded a Kody compute limit during storing the declared credential stamp.'
	const runPublish = async (failure: Error) => {
		resetMocks()
		mockModule.repoSessionRpc.mockReturnValue({
			getSessionInfo: vi.fn(async () => ({
				entity_type: 'package',
				source_id: 'source-1',
			})),
			publishSession: vi.fn(async () => {
				throw failure
			}),
		})
		return repoPublishSessionCapability
			.handler({ session_id: 'session-1' }, createCtx())
			.catch((caught: unknown) => caught)
	}

	const remapped = await runPublish(rawReset)
	expect(remapped).toBeInstanceOf(McpCallerError)
	expect((remapped as Error).message).toContain('exceeded a Kody compute limit')
	expect((remapped as Error).message).not.toContain(rawReset.message)
	expect(
		mockModule.rebuildPublishedPackageArtifactsViaRepoSession,
	).not.toHaveBeenCalled()

	const passedThrough = await runPublish(new Error(alreadyNamed))
	expect(passedThrough).toBeInstanceOf(McpCallerError)
	expect((passedThrough as Error).message).toBe(alreadyNamed)
	expect(
		mockModule.rebuildPublishedPackageArtifactsViaRepoSession,
	).not.toHaveBeenCalled()
})

/**
 * RepoSession finalize moves published_commit, re-projects job pins, and
 * seals the tip before repoPublishSession rebuilds artifacts in a second
 * step. A failed rebuild must settle like packagePublishExternalPush does:
 * drop the seal and compare-and-set the pointer back to the last built commit,
 * never over a newer publish, while serving_commit stays on the last build.
 */
test('repoPublishSession rolls a failed artifact rebuild back to the last built commit', async () => {
	const ownerId = ownerIdFromStored('user-1')
	const runPublish = async (input: {
		sessionInfo: { base_commit: string; published_commit: string }
		concurrentPublishedCommit?: string
	}) => {
		resetMocks()
		const sqlite = new DatabaseSync(':memory:')
		sqlite.exec(entitySourcesTableSql)
		const { getEntitySourceByIdForUser } = await vi.importActual<
			typeof EntitySourcesModule
		>('#worker/repo/entity-sources.ts')
		mockModule.getEntitySourceByIdForUser.mockImplementation(
			getEntitySourceByIdForUser,
		)
		sqlite
			.prepare(
				`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, serving_commit, created_at, updated_at)
				VALUES ('source-1', ?, 'package', 'package-1', 'repo-1', ?, 'commit-old', '2026-11-01', '2026-11-01')`,
			)
			.run(ownerId, input.sessionInfo.published_commit)
		const setPublishedCommit = (commit: string) =>
			sqlite
				.prepare(
					`UPDATE entity_sources SET published_commit = ? WHERE id = 'source-1'`,
				)
				.run(commit)
		const { kv } = createMemoryKvNamespace()
		const ctx = createCtx()
		ctx.env = {
			APP_DB: createD1FromSqlite(sqlite),
			BUNDLE_ARTIFACTS_KV: kv,
		} as unknown as Env
		const { storage } = finalizationStorage()
		const finalizer = new SessionPublishFinalization(
			storage,
			ctx.env,
			async () => {},
		)
		const sealKey = buildPublishedPublishChecksKvKey({
			sourceId: 'source-1',
			publishedCommit: 'commit-new',
		})
		mockModule.repoSessionRpc.mockReturnValue({
			getSessionInfo: vi.fn(async () => ({
				entity_type: 'package',
				source_id: 'source-1',
				...input.sessionInfo,
			})),
			// What RepoSession finalize leaves behind with
			// rebuildPackageArtifacts: false: pointer moved and tip sealed.
			publishSession: vi.fn(async (options) => {
				expect(options).toMatchObject({
					rebuildPackageArtifacts: false,
					trackPackageFinalization: true,
				})
				setPublishedCommit('commit-new')
				await kv.put(sealKey, JSON.stringify({ version: 1 }))
				await finalizer.schedule(finalizationInput)
				return {
					status: 'ok',
					sessionId: 'session-1',
					publishedCommit: 'commit-new',
					message: 'Published session to repo-1.',
				}
			}),
			finishPackagePublish: vi.fn(
				async (request) => await finalizer.finish(request),
			),
		})
		mockModule.rebuildPublishedPackageArtifactsViaRepoSession.mockImplementation(
			async () => {
				if (input.concurrentPublishedCommit) {
					setPublishedCommit(input.concurrentPublishedCommit)
				}
				throw new Error(
					'Package source publish succeeded, but bundle artifact rebuild failed for source "source-1" at commit "commit-new".',
				)
			},
		)
		const error = await repoPublishSessionCapability
			.handler(
				{ session_id: 'session-1', absorbed_upstream_commit: 'origin-head' },
				ctx,
			)
			.then(
				() => null,
				(caught: unknown) => caught,
			)
		const row = sqlite
			.prepare(
				`SELECT published_commit, serving_commit FROM entity_sources WHERE id = 'source-1'`,
			)
			.get()
		expect(await finalizer.status()).toMatchObject({
			state: 'finalization_failed',
			error_message: (error as Error).message,
		})
		return { error, row, sealed: (await kv.get(sealKey)) != null }
	}

	const failed = await runPublish({
		sessionInfo: { base_commit: 'commit-old', published_commit: 'commit-old' },
	})
	expect(failed.error).toBeInstanceOf(Error)
	expect((failed.error as Error).message).toMatch(
		/bundle artifact rebuild failed/,
	)
	expect((failed.error as Error).message).toMatch(/built commit "commit-old"/)
	expect(failed.row).toEqual({
		published_commit: 'commit-old',
		serving_commit: 'commit-old',
	})
	expect(failed.sealed).toBe(false)
	// Job pins and the package projection follow the restored pointer.
	expect(mockModule.refreshSavedPackageProjection).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerId,
			packageId: 'package-1',
			sourceId: 'source-1',
			rebuildArtifacts: false,
			audit: null,
		}),
	)
	expect(mockModule.absorbCommunityForkUpstream).not.toHaveBeenCalled()

	// A newer publish won the pointer while this rebuild ran: keep it, and
	// leave its projection to its own finalize.
	const raced = await runPublish({
		sessionInfo: { base_commit: 'commit-old', published_commit: 'commit-old' },
		concurrentPublishedCommit: 'commit-newer',
	})
	expect(raced.error).toBeInstanceOf(Error)
	expect(raced.row).toEqual({
		published_commit: 'commit-newer',
		serving_commit: 'commit-old',
	})
	expect(raced.sealed).toBe(false)
	expect(mockModule.refreshSavedPackageProjection).not.toHaveBeenCalled()

	// A resumed publish (an interrupted attempt already moved the pointer to
	// the session HEAD) still restores the last built commit.
	const resumed = await runPublish({
		sessionInfo: { base_commit: 'commit-old', published_commit: 'commit-new' },
	})
	expect(resumed.row).toEqual({
		published_commit: 'commit-old',
		serving_commit: 'commit-old',
	})
	expect(resumed.sealed).toBe(false)
	expect(mockModule.refreshSavedPackageProjection).toHaveBeenCalledTimes(1)
})
