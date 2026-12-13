import { beforeEach, expect, test, vi } from 'vitest'
import { promotionIsServing, runPreviewPromotion } from './promote.ts'
import type { RepoExternalPublishResult } from '#worker/repo/types.ts'

const mocks = vi.hoisted(() => ({
	preview: vi.fn(),
	source: vi.fn(),
	package: vi.fn(),
	main: vi.fn(),
	load: vi.fn(),
	stage: vi.fn(),
	move: vi.fn(),
	record: vi.fn(),
	settle: vi.fn(),
	bundle: vi.fn(),
	compute: vi.fn(),
	approved: vi.fn(),
}))
vi.mock('./repo.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('./repo.ts')>()),
	getActivePackagePreview: mocks.preview,
	recordPreviewPromotion: mocks.record,
	settlePreviewPromotion: mocks.settle,
}))
vi.mock('./artifact.ts', () => ({ loadPackagePreviewArtifact: mocks.load }))
vi.mock('./prod-grant-needs.ts', () => ({
	computeProdPreviewGrantNeeds: mocks.compute,
}))
vi.mock('#worker/repo/artifacts.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('#worker/repo/artifacts.ts')>()),
	resolveArtifactSourceBranchTip: mocks.main,
}))
vi.mock('#worker/repo/published-source-sync.ts', () => ({
	stagePackagePreviewCommit: mocks.stage,
	fastForwardPackageCodemodBranch: mocks.move,
}))
vi.mock('#worker/repo/entity-sources.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('#worker/repo/entity-sources.ts')>()),
	readEntitySourceById: mocks.source,
}))
vi.mock('#worker/package-registry/repo.ts', async (importOriginal) => ({
	...(await importOriginal<
		typeof import('#worker/package-registry/repo.ts')
	>()),
	getSavedPackageById: mocks.package,
}))
vi.mock('#worker/package-runtime/module-graph-bundle-builders.ts', () => ({
	buildKodyAppBundle: mocks.bundle,
}))
vi.mock(
	'#worker/package-capabilities/capability-approvals-repo.ts',
	async (importOriginal) => ({
		...(await importOriginal<
			typeof import('#worker/package-capabilities/capability-approvals-repo.ts')
		>()),
		getServedPackageCapabilityApproval: mocks.approved,
	}),
)
vi.mock('#worker/credentials/credential-needs-approval.ts', () => ({
	diffCredentialNeeds: vi.fn(),
	reviewsCredentialNeedsAtServingHold: async () => false,
}))
vi.mock(
	'#worker/package-runtime/package-app-profile.ts',
	async (importOriginal) => ({
		...(await importOriginal<
			typeof import('#worker/package-runtime/package-app-profile.ts')
		>()),
		loadPublisherAccess: async () => ({}),
		resolvePackageAppProfileNeeds: () => ({ grants: [], missing: [] }),
	}),
)

const input = {
	env: { APP_DB: {} } as Env,
	id: 'preview',
	actorId: 'person',
	orgId: 'org',
	sourceId: 'source',
	artifactDigest: 'digest',
}
const row = {
	id: 'preview',
	org_id: 'org',
	source_id: 'source',
	source_package_id: 'pkg',
	source_commit: 'reviewed',
	artifact_digest: 'digest',
	promotion_base_commit: 'base',
	promotion_commit: null,
}
const source = {
	id: 'source',
	user_id: 'org',
	entity_id: 'pkg',
	entity_kind: 'package',
	repo_id: 'repo',
	source_root: '/',
	published_commit: 'base',
	serving_commit: 'base',
	held_commit: null,
}
const pkg = {
	id: 'pkg',
	kodyId: 'app',
	sourceId: 'source',
	isInternetVisible: false,
}
const published = {
	status: 'already_published',
	published_commit: 'candidate',
} as const
const publish = vi.fn<Parameters<typeof runPreviewPromotion>[1]>()

beforeEach(() => {
	vi.resetAllMocks()
	mocks.preview.mockResolvedValue(row)
	mocks.source.mockResolvedValue(source)
	mocks.package.mockResolvedValue(pkg)
	mocks.main.mockResolvedValue('base')
	mocks.stage.mockResolvedValue('candidate')
	mocks.record.mockResolvedValue({ id: 'preview' })
	mocks.move.mockImplementation(async () => {
		mocks.main.mockResolvedValue('candidate')
		return 'fast_forwarded'
	})
	mocks.load.mockResolvedValue({
		row,
		sourceFiles: { 'app.ts': 'reviewed bytes' },
		exactSourceBytes: {},
		preview: {
			artifactDigest: 'digest',
			bundle: { dependencies: [] },
			manifest: { exports: {}, kody: { app: { entry: './app.ts' } } },
		},
	})
	mocks.bundle.mockResolvedValue({ dependencies: [] })
	publish.mockImplementation(async ({ beforeFinalize }) => {
		await beforeFinalize()
		return published
	})
})

test('refuses a moved main or a stale artifact without staging or publishing', async () => {
	mocks.main.mockResolvedValue('new-main')
	await expect(runPreviewPromotion(input, publish)).rejects.toThrow(
		'Git main moved',
	)
	await expect(
		runPreviewPromotion({ ...input, artifactDigest: 'different' }, publish),
	).rejects.toThrow('revision changed')
	expect(mocks.stage).not.toHaveBeenCalled()
	expect(publish).not.toHaveBeenCalled()
})

test('refuses unrecoverable artifact bytes and changed dependency pins', async () => {
	mocks.load.mockResolvedValueOnce(null)
	await expect(runPreviewPromotion(input, publish)).rejects.toThrow(
		'exact preview build',
	)
	const loaded = await mocks.load()
	mocks.load.mockResolvedValueOnce({ ...loaded, exactSourceBytes: undefined })
	await expect(runPreviewPromotion(input, publish)).rejects.toThrow(
		'sealed without exact source bytes',
	)
	expect(mocks.stage).not.toHaveBeenCalled()
	mocks.bundle.mockResolvedValue({
		dependencies: [{ sourceId: 'dep', publishedCommit: 'changed' }],
	})
	await expect(runPreviewPromotion(input, publish)).rejects.toThrow(
		'dependency changed',
	)
	expect(mocks.move).not.toHaveBeenCalled()
})

test('failed normal publish checks do not advance main', async () => {
	publish.mockResolvedValue({
		status: 'checks_failed',
		run_id: 'run',
		manifest: null,
		failed_checks: [{ kind: 'lint', message: 'Lint failed', ok: false }],
	} as RepoExternalPublishResult)
	await expect(runPreviewPromotion(input, publish)).rejects.toThrow(
		'Lint failed',
	)
	expect(mocks.move).not.toHaveBeenCalled()
	expect(mocks.record).not.toHaveBeenCalled()
})

test('rechecks dependency pins from handler-only imports', async () => {
	const loaded = await mocks.load()
	const dependencies = [{ sourceId: 'handler-dep', publishedCommit: 'pinned' }]
	mocks.load.mockResolvedValue({
		...loaded,
		sourceFiles: {
			...loaded.sourceFiles,
			'job.ts': 'import dep from "kody:@owner/handler-dep"; export default dep',
		},
		preview: {
			...loaded.preview,
			bundle: { dependencies },
			manifest: {
				exports: {},
				kody: {
					app: { entry: './app.ts' },
					jobs: { nightly: { entry: './job.ts' } },
				},
			},
		},
	})
	mocks.bundle.mockImplementation(async ({ entryPoint, sourceFiles }) => ({
		dependencies: sourceFiles[entryPoint].includes('import("./job.ts")')
			? dependencies
			: [],
	}))
	await expect(runPreviewPromotion(input, publish)).resolves.toMatchObject({
		commit: 'candidate',
	})
	expect(mocks.move).toHaveBeenCalledOnce()
})

test('refuses promotion if normal publish would omit reviewed files', async () => {
	const loaded = await mocks.load()
	mocks.load.mockResolvedValue({
		...loaded,
		sourceFiles: { ...loaded.sourceFiles, '.kodyignore': 'app.ts' },
	})
	await expect(runPreviewPromotion(input, publish)).rejects.toThrow(
		'omit reviewed files',
	)
	expect(mocks.stage).not.toHaveBeenCalled()
})

test('a wider public serving set is refused before main moves', async () => {
	mocks.package.mockResolvedValue({ ...pkg, isInternetVisible: true })
	mocks.approved.mockResolvedValue({ capabilitySetJson: '[]' })
	mocks.compute.mockResolvedValue({
		credentialNeeds: [],
		profileNeeds: [],
		review: { siteRole: null },
		capabilitySet: { entries: [{ kind: 'storage', hosts: [], via: ['app'] }] },
	})
	await expect(runPreviewPromotion(input, publish)).rejects.toThrow(
		'Use the normal publish workflow',
	)
	expect(mocks.record).not.toHaveBeenCalled()
	expect(mocks.move).not.toHaveBeenCalled()
})

test('stages exact bytes and retries the same candidate after finalization fails', async () => {
	publish.mockImplementationOnce(async ({ beforeFinalize }) => {
		await beforeFinalize()
		throw new Error('Finalize interrupted')
	})
	expect(await runPreviewPromotion(input, publish)).toEqual({
		status: 'finish_publishing',
		commit: 'candidate',
	})
	expect(mocks.stage).toHaveBeenCalledWith(
		expect.objectContaining({
			baseCommit: 'base',
			sourceCommit: 'reviewed',
			files: { 'app.ts': 'reviewed bytes' },
		}),
	)
	expect(mocks.record).toHaveBeenCalledWith(
		expect.objectContaining({ commit: 'candidate', artifactDigest: 'digest' }),
	)
	mocks.preview.mockResolvedValue({ ...row, promotion_commit: 'candidate' })
	mocks.source.mockResolvedValue({
		...source,
		published_commit: 'candidate',
		held_commit: 'candidate',
	})
	expect(await runPreviewPromotion(input, publish)).toEqual({
		status: 'finish_publishing',
		commit: 'candidate',
	})
	expect(mocks.stage).toHaveBeenCalledTimes(1)
	expect(mocks.move).toHaveBeenCalledTimes(1)
	expect(publish).toHaveBeenLastCalledWith(
		expect.objectContaining({ commit: 'candidate', resume: true }),
	)
	mocks.source.mockResolvedValue({
		...source,
		published_commit: 'candidate',
		serving_commit: 'candidate',
	})
	expect(await runPreviewPromotion(input, publish)).toEqual({
		status: 'published',
		commit: 'candidate',
	})
})

test('the exact candidate must match all three pointers and cannot be held', () => {
	const serving = {
		published_commit: 'candidate',
		serving_commit: 'candidate',
		held_commit: null,
	}
	expect(promotionIsServing('candidate', serving, 'candidate')).toBe(true)
	expect(promotionIsServing('different', serving, 'candidate')).toBe(false)
	expect(
		promotionIsServing(
			'candidate',
			{ ...serving, published_commit: 'base' },
			'candidate',
		),
	).toBe(false)
	expect(
		promotionIsServing(
			'candidate',
			{ ...serving, serving_commit: 'base' },
			'candidate',
		),
	).toBe(false)
	expect(
		promotionIsServing(
			'candidate',
			{ ...serving, held_commit: 'candidate' },
			'candidate',
		),
	).toBe(false)
})
