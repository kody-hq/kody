import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { resolveUploadedPublishBuildForPublish } from './store.ts'
import { dispatchProvider } from './provider-dispatch.ts'
import { resolveBuildBinding } from './provider-binding.ts'

const mocks = vi.hoisted(() => ({
	invoke: vi.fn(),
	read: vi.fn(),
	manifest: vi.fn(),
	allowed: vi.fn(),
}))
vi.mock('#worker/package-invocations/module-execution.ts', () => ({
	runSavedPackageModuleOnce: mocks.invoke,
}))
vi.mock('#worker/repo/artifact-file.ts', () => ({
	readArtifactFileAtCommit: mocks.read,
}))
vi.mock('#worker/package-registry/source.ts', () => ({
	loadServingPackageManifestBySourceId: mocks.manifest,
}))
vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: async () => ({ id: 'provider', sourceId: 'src' }),
}))
vi.mock('#worker/authorization/authorize.ts', () => ({
	authorize: mocks.allowed,
	packageResource: () => ({}),
}))
vi.mock('./flag.ts', () => ({ isPublishOffloadEnabledFor: async () => true }))
vi.mock('./publish-routing.ts', () => ({ parsePublishBinding: () => null }))
vi.mock('./build-plan.ts', () => ({
	createPublishBuildPlan: async ({ bytes }: { bytes: Uint8Array }) => ({
		assetDirectory: new TextDecoder()
			.decode(bytes)
			.includes('kody:build-assets')
			? 'dist'
			: null,
	}),
}))
let db: DatabaseSync
let env: Env
function run() {
	return dispatchProvider({
		env,
		baseUrl: 'https://kody.test',
		request: { org: { id: 'org' }, actor: { userId: 'person' } } as never,
		packageId: 'app',
		packageName: 'site',
		sourceId: 'src-site',
		repoId: 'repo',
		commit: 'c'.repeat(40),
	})
}
beforeEach(() => {
	vi.clearAllMocks()
	db = new DatabaseSync(':memory:')
	for (const migration of [
		'0247-publish-builds',
		'0289-publish-build-documents-in-r2',
		'0464-build-provider-bindings',
	]) {
		db.exec(
			readFileSync(
				new URL('../../migrations/' + migration + '.sql', import.meta.url),
				'utf8',
			),
		)
	}
	db.exec(
		"INSERT INTO build_provider_bindings VALUES ('org','','ci','provider','approved','owner','today','default')",
	)
	env = { APP_DB: createD1FromSqlite(db) } as Env
	mocks.manifest.mockResolvedValue({
		source: { published_commit: 'approved' },
		manifest: {
			kody: { buildProvider: { id: 'ci' } },
			exports: { './buildProvider': './build.ts' },
		},
	})
	mocks.read.mockResolvedValue(
		new TextEncoder().encode('{"scripts":{"kody:build-assets":"vite build"}}'),
	)
	mocks.invoke.mockImplementation(async () => {
		db.exec("UPDATE publish_builds SET status='sealed'")
		return { kind: 'completed', result: { accepted: true } }
	})
})
afterEach(() => db.close())

test('an app override takes priority over the org default and cannot cross orgs', async () => {
	db.exec(
		"INSERT INTO build_provider_bindings VALUES ('org','app','other','other-pkg','approved','owner','today','override')",
	)
	expect(
		(await resolveBuildBinding(env.APP_DB, 'org', 'app'))?.provider_id,
	).toBe('other')
	expect(
		(await resolveBuildBinding(env.APP_DB, 'org', 'other-app'))?.provider_id,
	).toBe('ci')
	expect(await resolveBuildBinding(env.APP_DB, 'other', 'app')).toBeNull()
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
				ticket: expect.stringMatching(/^kpb_/),
				packageId: 'app',
				commit: 'c'.repeat(40),
			}),
		}),
	)
	expect(mocks.allowed).toHaveBeenCalledOnce()
})
test('ordinary packages do not start CI', async () => {
	mocks.read.mockResolvedValueOnce(new TextEncoder().encode('{}'))
	expect(await run()).toBeNull()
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
	const consume = (buildId: string) =>
		resolveUploadedPublishBuildForPublish({
			db: env.APP_DB,
			buildId,
			packageId: 'app',
			sourceId: 'src-site',
			commit: 'c'.repeat(40),
			requesterUserId: 'person',
			orgId: 'org',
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
	if (!result) throw new Error('Expected provider')
	await expect(consume(result.buildId)).resolves.toMatchObject({
		origin: 'provider',
	})
	db.exec("UPDATE build_provider_bindings SET approval_id='new'")
	await expect(consume(result.buildId)).rejects.toThrow(/no current approval/)
	db.exec('DELETE FROM build_provider_bindings')
	await expect(consume(result.buildId)).rejects.toThrow(/no current approval/)
})
