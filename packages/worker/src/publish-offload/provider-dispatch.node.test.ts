import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { resolveUploadedPublishBuildForPublish } from './store.ts'
import { dispatchProvider } from './provider-dispatch.ts'
import { resolveBuildBindings } from './provider-binding.ts'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(),

	manifest: vi.fn(),
	allowed: vi.fn(),
}))
vi.mock('#worker/package-invocations/module-execution.ts', () => ({
	runSavedPackageModuleOnce: mocks.invoke,
}))
vi.mock('#worker/package-registry/source.ts', () => ({
	loadServingPackageManifestBySourceId: mocks.manifest,
}))
vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: async (
		_db: unknown,
		{ packageId }: { packageId: string },
	) => ({ id: packageId, sourceId: 'src' }),
}))
vi.mock('#worker/authorization/authorize.ts', () => ({
	authorize: mocks.allowed,
	packageResource: () => ({}),
}))
vi.mock('./flag.ts', () => ({ isPublishOffloadEnabledFor: async () => true }))
let db: DatabaseSync
let env: Env
function run(assetDirectory: string | null = 'dist') {
	return dispatchProvider({
		env,
		baseUrl: 'https://kody.test',
		request: {
			org: { id: 'org', slug: 'team' },
			actor: { userId: 'person' },
		} as never,
		packageId: 'app',
		packageName: 'site',
		sourceId: 'src-site',
		buildRequest: {
			version: 1,
			assetDirectory,
			packageId: 'app',
			commit: 'c'.repeat(40),
			targetsSha256: 'a'.repeat(64),
		},
		commit: 'c'.repeat(40),
	})
}
beforeEach(() => {
	vi.clearAllMocks()
	db = new DatabaseSync(':memory:')
	for (const migration of [
		'0247-publish-builds',
		'0289-publish-build-documents-in-r2',
		'0467-build-provider-bindings',
	]) {
		db.exec(
			readFileSync(
				new URL('../../migrations/' + migration + '.sql', import.meta.url),
				'utf8',
			),
		)
	}
	db.exec(
		"INSERT INTO build_provider_bindings VALUES ('org','','ci','provider','approved','owner','today','default',0)",
	)
	env = { APP_DB: createD1FromSqlite(db) } as Env
	mocks.manifest.mockResolvedValue({
		source: { published_commit: 'approved' },
		manifest: {
			kody: { buildProvider: { id: 'ci' } },
			exports: { './buildProvider': './build.ts' },
		},
	})
	mocks.invoke.mockImplementation(async () => {
		db.exec("UPDATE publish_builds SET status='sealed'")
		return { kind: 'completed', result: { accepted: true } }
	})
})
afterEach(() => db.close())

test('an app override takes priority over the org default and cannot cross orgs', async () => {
	db.exec(
		"INSERT INTO build_provider_bindings VALUES ('org','app','other','other-pkg','approved','owner','today','override',0)",
	)
	expect(
		(await resolveBuildBindings(env.APP_DB, 'org', 'app'))[0]?.provider_id,
	).toBe('other')
	expect(
		(await resolveBuildBindings(env.APP_DB, 'org', 'other-app'))[0]
			?.provider_id,
	).toBe('ci')
	expect(await resolveBuildBindings(env.APP_DB, 'other', 'app')).toEqual([])
})
test('only an approved revision gets a one-build ticket, and no ticket is persisted in workflow output', async () => {
	const result = await run()
	expect(result).toEqual({
		kind: 'provider',
		buildId: expect.stringMatching(/^pb_/),
	})
	expect(mocks.invoke).toHaveBeenCalledWith(
		expect.objectContaining({
			sourceRevision: { pinnedCommit: 'approved' },
			params: expect.objectContaining({
				buildRequest: expect.objectContaining({
					version: 1,
					assetDirectory: 'dist',
				}),
				ticket: expect.stringMatching(/^kpb_/),
				packageId: 'app',
				commit: 'c'.repeat(40),
			}),
		}),
	)
	expect(mocks.allowed).toHaveBeenCalledOnce()
})
test('ordinary packages do not start CI', async () => {
	expect(await run(null)).toBeNull()
	expect(mocks.invoke).not.toHaveBeenCalled()
})
test('a changed provider or a publisher without execute access gets no ticket', async () => {
	db.exec("UPDATE build_provider_bindings SET provider_commit='old'")
	await expect(run()).rejects.toThrow(/provider changed/)
	db.exec("UPDATE build_provider_bindings SET provider_commit='approved'")
	mocks.allowed.mockRejectedValueOnce(new Error('denied'))
	await expect(run()).rejects.toThrow('denied')
	expect(mocks.invoke).not.toHaveBeenCalled()
	expect(db.prepare('SELECT id FROM publish_builds').get()).toBeUndefined()
})
test('revoking approval during a build prevents accepting the upload', async () => {
	mocks.invoke.mockImplementationOnce(async () => {
		db.exec(
			"DELETE FROM build_provider_bindings; UPDATE publish_builds SET status='sealed'",
		)
		return { kind: 'completed', result: { accepted: true } }
	})
	await expect(run()).rejects.toThrow(/approval changed/)
	expect(db.prepare('SELECT status FROM publish_builds').get()?.status).toBe(
		'rejected',
	)
})

test('a sealed upload needs the dispatch release and the same live approval on replay', async () => {
	const consume = (
		buildId: string,
		override: Partial<
			Parameters<typeof resolveUploadedPublishBuildForPublish>[0]
		> = {},
	) =>
		resolveUploadedPublishBuildForPublish({
			db: env.APP_DB,
			buildId,
			packageId: 'app',
			sourceId: 'src-site',
			commit: 'c'.repeat(40),
			requesterUserId: 'person',
			orgId: 'org',
			...override,
		})
	mocks.invoke.mockImplementationOnce(async () => {
		db.exec(
			"UPDATE publish_builds SET status='sealed',document_sha256='digest'",
		)
		const row = db.prepare('SELECT id FROM publish_builds').get()
		await expect(consume(String(row?.id))).rejects.toThrow(
			/no current approval/,
		)
		return { kind: 'completed', result: { accepted: true } }
	})
	const result = await run()
	db.exec(
		"ALTER TABLE publish_builds ADD COLUMN assets_digest TEXT; ALTER TABLE publish_builds ADD COLUMN assets_sealed INTEGER; UPDATE publish_builds SET assets_sealed=1,assets_digest='private-output'",
	)
	if (!result) throw new Error('Expected provider')
	await expect(consume(result.buildId)).resolves.toMatchObject({
		origin: 'provider',
		assetsDigest: 'private-output',
	})
	for (const mismatch of [
		{ packageId: 'other' },
		{ sourceId: 'other' },
		{ orgId: 'other' },
		{ requesterUserId: 'other' },
		{ commit: 'b'.repeat(40) },
	]) {
		await expect(consume(result.buildId, mismatch)).rejects.toThrow(
			/Publish build rejected/,
		)
	}
	db.exec("UPDATE build_provider_bindings SET approval_id='new'")
	await expect(consume(result.buildId)).rejects.toThrow(/no current approval/)
	db.exec('DELETE FROM build_provider_bindings')
	await expect(consume(result.buildId)).rejects.toThrow(/no current approval/)
})

function withProbes() {
	mocks.manifest.mockResolvedValue({
		source: { published_commit: 'approved' },
		manifest: {
			kody: { buildProvider: { id: 'ci' } },
			exports: { './canBuild': './check.ts', './buildProvider': './build.ts' },
		},
	})
	db.exec(
		"INSERT INTO build_provider_bindings VALUES ('org','','ci','second','approved','owner','today','fallback',2)",
	)
}

test('tries approved providers in order and issues one ticket only after acceptance', async () => {
	withProbes()
	mocks.invoke
		.mockResolvedValueOnce({ kind: 'completed', result: false })
		.mockResolvedValueOnce({
			kind: 'completed',
			result: {
				suitable: true,
				estimatedCost: 0,
				estimatedSeconds: 45,
				reason: 'cached',
			},
		})
	expect(await run(null)).toMatchObject({ kind: 'provider' })
	expect(
		mocks.invoke.mock.calls.map(([call]) => [
			call.savedPackage.id,
			call.invocationName,
		]),
	).toEqual([
		['provider', './canBuild'],
		['second', './canBuild'],
		['second', './buildProvider'],
	])
	for (const [probe] of mocks.invoke.mock.calls.slice(0, 2)) {
		expect(probe.sourceRevision).toEqual({ pinnedCommit: 'approved' })
		expect(probe.params).toStrictEqual({
			version: 1,
			orgId: 'org',
			org: 'team',
			packageId: 'app',
			packageName: 'site',
			commit: 'c'.repeat(40),
			assetDirectory: null,
		})
	}
	expect(
		db
			.prepare('SELECT context_id,provider_release_id FROM publish_builds')
			.all(),
	).toEqual([{ context_id: 'second', provider_release_id: 'fallback' }])
})

test('a declining app override never probes org defaults', async () => {
	withProbes()
	db.exec(
		"INSERT INTO build_provider_bindings VALUES ('org','app','ci','custom','approved','owner','today','override',5)",
	)
	mocks.invoke.mockResolvedValueOnce({
		kind: 'completed',
		result: { suitable: false },
	})
	expect(await run()).toBeNull()
	expect(mocks.invoke).toHaveBeenCalledOnce()
	expect(mocks.invoke.mock.calls[0]?.[0].savedPackage.id).toBe('custom')
	expect(db.prepare('SELECT id FROM publish_builds').get()).toBeUndefined()
})

test.each([
	null,
	'yes',
	{ suitable: 1 },
	{ suitable: true, estimatedCost: -1 },
])('invalid offer %j stops before dispatch', async (result) => {
	withProbes()
	mocks.invoke.mockResolvedValueOnce({ kind: 'completed', result })
	await expect(run()).rejects.toThrow(/canBuild/)
	expect(mocks.invoke).toHaveBeenCalledOnce()
	expect(db.prepare('SELECT id FROM publish_builds').get()).toBeUndefined()
})

test('an approval removed during a probe cannot receive a ticket', async () => {
	withProbes()
	mocks.invoke.mockImplementationOnce(async () => {
		db.exec('DELETE FROM build_provider_bindings')
		return { kind: 'completed', result: true }
	})
	await expect(run()).rejects.toThrow(/approval changed/)
	expect(mocks.invoke).toHaveBeenCalledOnce()
	expect(db.prepare('SELECT id FROM publish_builds').get()).toBeUndefined()
})

test('a failed probe or failed dispatch never tries the next provider', async () => {
	withProbes()
	mocks.invoke.mockResolvedValueOnce({ kind: 'failed' })
	await expect(run()).rejects.toThrow(/suitability/)
	mocks.invoke
		.mockResolvedValueOnce({ kind: 'completed', result: true })
		.mockResolvedValueOnce({ kind: 'completed', result: { accepted: false } })
	await expect(run()).rejects.toThrow(/did not accept/)
	expect(mocks.invoke).toHaveBeenCalledTimes(3)
	expect(db.prepare('SELECT status FROM publish_builds').all()).toEqual([
		{ status: 'rejected' },
	])
})
