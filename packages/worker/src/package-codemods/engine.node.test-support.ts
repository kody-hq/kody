import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { vi } from 'vitest'
import { kvValueMaxBytes } from '#worker/chunked-kv.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import type * as RepoChecks from '#worker/repo/checks.ts'
import {
	createPackageCodemodRun,
	insertPackageCodemodRunItem,
} from './ledger.ts'
import type * as Registry from './registry.ts'
import type { PackageCodemod } from './types.ts'

const mocks = vi.hoisted(() => ({
	listSavedPackagesByUserId: vi.fn(),
	listSavedPackagesPage: vi.fn(),
	loadPackageSourceBySourceId: vi.fn(),
	syncArtifactSourceSnapshot: vi.fn(),
	writePackageCodemodBranch: vi.fn(),
	fastForwardPackageCodemodBranch: vi.fn(),
	refreshSavedPackageProjection: vi.fn(),
	resolveArtifactSourceHead: vi.fn(),
	resolveArtifactSourceBranchTip: vi.fn(),
	openKodyPackageMergeRequest: vi.fn(),
	recordKodyPackageMergeRequestHistory: vi.fn(),
	closeKodyPackageMergeRequest: vi.fn(),
	publishFromExternalRef: vi.fn(),
	notifyKodyMigrationOwners: vi.fn(),
	runRepoChecks: vi.fn(),
	dispatchPackageCodemodSubscriptionEvent: vi.fn(),
	getPackageScopeByUserId: vi.fn(
		async (_db: D1Database, userId: string) => userId,
	),
}))

export function getMocks() {
	return mocks
}

const branchFixtureCodemod = vi.hoisted((): PackageCodemod => ({
	id: 'test-branch-fixture',
	description: 'Fixture for the branch-based codemod lane.',
	detect: (files) =>
		files['index.ts']?.includes('// branch fixture')
			? []
			: [{ path: 'index.ts', message: 'Missing branch fixture marker.' }],
	transform: (files) => {
		const source = files['index.ts'] ?? ''
		if (source.includes('// branch fixture')) {
			return { files, changed: false, changedPaths: [], needsManual: [] }
		}
		return {
			files: { ...files, 'index.ts': `${source}// branch fixture\n` },
			changed: true,
			changedPaths: ['index.ts'],
			needsManual: [],
		}
	},
}))

export function getBranchFixtureCodemod() {
	return branchFixtureCodemod
}

vi.mock('#worker/package-registry/user-scope.ts', () => ({
	getPackageScopeByUserId: mocks.getPackageScopeByUserId,
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	listSavedPackagesByUserId: mocks.listSavedPackagesByUserId,
	listSavedPackagesPage: mocks.listSavedPackagesPage,
}))
vi.mock('#worker/package-registry/source.ts', () => ({
	loadPackageSourceBySourceId: mocks.loadPackageSourceBySourceId,
}))
vi.mock('#worker/repo/source-sync.ts', () => ({
	syncArtifactSourceSnapshot: mocks.syncArtifactSourceSnapshot,
}))
vi.mock('#worker/repo/published-source-sync.ts', () => ({
	writePackageCodemodBranch: mocks.writePackageCodemodBranch,
	fastForwardPackageCodemodBranch: mocks.fastForwardPackageCodemodBranch,
}))
vi.mock('#worker/package-registry/service.ts', () => ({
	refreshSavedPackageProjection: mocks.refreshSavedPackageProjection,
}))
vi.mock('#worker/repo/artifacts.ts', () => ({
	resolveArtifactSourceHead: mocks.resolveArtifactSourceHead,
	resolveArtifactSourceBranchTip: mocks.resolveArtifactSourceBranchTip,
}))
vi.mock('#worker/package-capabilities/package-merge-requests.ts', () => ({
	openKodyPackageMergeRequest: mocks.openKodyPackageMergeRequest,
	recordKodyPackageMergeRequestHistory:
		mocks.recordKodyPackageMergeRequestHistory,
	closeKodyPackageMergeRequest: mocks.closeKodyPackageMergeRequest,
}))
vi.mock('#worker/repo/repo-session-rpc.ts', () => ({
	repoSessionRpc: () => ({
		publishFromExternalRef: (...args: Array<unknown>) =>
			mocks.publishFromExternalRef(...args),
	}),
}))
vi.mock('./migration-owner-notice.ts', () => ({
	notifyKodyMigrationOwners: mocks.notifyKodyMigrationOwners,
}))
vi.mock('#worker/repo/checks.ts', async (importOriginal) => ({
	...(await importOriginal<typeof RepoChecks>()),
	runRepoChecks: mocks.runRepoChecks,
}))
vi.mock('./registry.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof Registry>()
	return {
		...actual,
		getPackageCodemodById: (id: string) =>
			id === branchFixtureCodemod.id
				? branchFixtureCodemod
				: actual.getPackageCodemodById(id),
	}
})
vi.mock('./subscription-events.ts', () => ({
	packageCodemodAppliedTopic: 'package.codemod.applied',
	packageCodemodRevertedTopic: 'package.codemod.reverted',
	createPackageCodemodSubscriptionCache: () => ({
		load: async () => ({ subscriptions: [], discoveryErrors: [] }),
	}),
	dispatchPackageCodemodSubscriptionEvent:
		mocks.dispatchPackageCodemodSubscriptionEvent,
}))

const { buildPackageCodemodRevertSnapshotKvKey, runPackageCodemodStep } =
	await import('./engine.ts')
export { buildPackageCodemodRevertSnapshotKvKey }

export const codemodId = '0001-ambient-storage-to-package-storage'
const userScope = {
	kind: 'user',
	userId: ownerIdFromStored('user-1'),
} as const
export const fleetScope = { kind: 'fleet' } as const

function createKv() {
	const store = new Map<
		string,
		{ value: string | ArrayBuffer; expirationTtl?: number }
	>()
	return {
		store,
		namespace: {
			async get(key: string, type?: string) {
				const value = store.get(key)?.value ?? null
				return type === 'json' && typeof value === 'string'
					? JSON.parse(value)
					: value
			},
			async put(
				key: string,
				value: string | ArrayBuffer,
				options?: { expirationTtl?: number },
			) {
				const byteLength =
					typeof value === 'string'
						? Buffer.byteLength(value)
						: value.byteLength
				if (byteLength > kvValueMaxBytes) {
					throw new Error(
						`KV PUT failed: 413 Value length of ${byteLength} exceeds limit of ${kvValueMaxBytes}.`,
					)
				}
				store.set(key, { value, expirationTtl: options?.expirationTtl })
			},
			async delete(key: string) {
				store.delete(key)
			},
		} as unknown as KVNamespace,
	}
}

let migratedSnapshot: Uint8Array | undefined

function createMigratedSqlite() {
	if (!migratedSnapshot) {
		const seed = new DatabaseSync(':memory:')
		applyAllMigrations(seed, new URL('../../migrations/', import.meta.url))
		migratedSnapshot = seed.serialize()
		seed.close()
	}
	const sqlite = new DatabaseSync(':memory:')
	sqlite.deserialize(migratedSnapshot)
	return sqlite
}

export function createEnv() {
	const kv = createKv()
	const sqlite = createMigratedSqlite()
	return {
		env: {
			APP_DB: createD1FromSqlite(sqlite),
			BUNDLE_ARTIFACTS_KV: kv.namespace,
			APP_BASE_URL: 'https://example.com',
		} as Env,
		kv,
	}
}

type StepInput = Parameters<typeof runPackageCodemodStep>[0]

export function step(env: Env, input: Partial<StepInput> = {}) {
	return runPackageCodemodStep({
		env,
		baseUrl: 'https://example.com',
		initiatedByUserId: 'user-1',
		codemodId,
		mode: 'scan',
		scope: userScope,
		limit: 10,
		...input,
	} as StepInput)
}

export function savedPackage(
	id: string,
	input: {
		codemodsOptedOutAt?: string | null
		userId?: string
		kodyId?: string
		sourceId?: string
	} = {},
) {
	const userId = input.userId ?? 'user-1'
	const kodyId = input.kodyId ?? id.replace(/^pkg-/, '')
	return {
		id,
		userId,
		name: `@${userId}/${kodyId}`,
		kodyId,
		description: kodyId,
		tags: [],
		searchText: null,
		sourceId: input.sourceId ?? `source-${kodyId}`,
		hasApp: false,
		hidden: false,
		isPrivate: true,
		codemodsOptedOutAt: input.codemodsOptedOutAt ?? null,
		isInternetVisible: false,
		lockedAt: null as string | null,
		createdAt: '2026-07-30T00:00:00.000Z',
		updatedAt: '2026-07-30T00:00:00.000Z',
	}
}

function packageJson(kodyId: string) {
	return `${JSON.stringify(
		{
			name: `@user/${kodyId}`,
			exports: { '.': './index.ts' },
			kody: { id: kodyId, description: 'Package for codemod tests.' },
		},
		null,
		'\t',
	)}\n`
}

export function ambientFiles() {
	return {
		'package.json': packageJson('demo'),
		'index.ts':
			"import { storage } from 'kody:runtime'\nexport async function run() {\n\treturn storage.get('k')\n}\n",
	}
}

export function cleanFiles() {
	return {
		'package.json': packageJson('clean'),
		'index.ts':
			"import { packageStorage } from 'kody:runtime'\nexport async function run() {\n\treturn packageStorage().get('k')\n}\n",
	}
}

export function loadedSource(input: {
	files: Record<string, string>
	publishedCommit: string | null
	repoId: string
	sourceId: string
	userId: string
}) {
	return {
		source: {
			id: input.sourceId,
			user_id: input.userId,
			entity_kind: 'package',
			repo_id: input.repoId,
			published_commit: input.publishedCommit,
			indexed_commit: input.publishedCommit,
			manifest_path: 'package.json',
			source_root: '/',
			created_at: '2026-07-30T00:00:00.000Z',
			updated_at: '2026-07-30T00:00:00.000Z',
		},
		files: input.files,
		manifest: {},
	}
}

/** Every source loads with `repo_id === sourceId` and published at `commit-<sourceId>`. */
export function mockSourcesByIdWith(files: () => Record<string, string>) {
	mocks.loadPackageSourceBySourceId.mockImplementation(
		async (input: { sourceId: string; userId: string }) =>
			loadedSource({
				files: files(),
				publishedCommit: `commit-${input.sourceId}`,
				repoId: input.sourceId,
				sourceId: input.sourceId,
				userId: input.userId,
			}),
	)
}

/** One ambient package whose repo HEAD matches its published commit. */
export function mockSinglePackage(pkg: ReturnType<typeof savedPackage>) {
	mocks.listSavedPackagesByUserId.mockResolvedValue([pkg])
	mocks.loadPackageSourceBySourceId.mockResolvedValue(
		loadedSource({
			files: ambientFiles(),
			publishedCommit: `commit-repo-${pkg.kodyId}`,
			repoId: `repo-${pkg.kodyId}`,
			sourceId: pkg.sourceId,
			userId: pkg.userId,
		}),
	)
}

export function checkResult(ok: boolean, message = 'ok') {
	return {
		ok,
		results: [{ kind: 'lint', ok, message }],
		manifest: {},
		sourceFiles: {},
	}
}

export function mockChecksByIndex(
	check: (index: string) => ReturnType<typeof checkResult>,
) {
	mocks.runRepoChecks.mockImplementation(
		async (input: {
			workspace: { readFile(path: string): Promise<string | null> }
		}) => check((await input.workspace.readFile('index.ts')) ?? ''),
	)
}

export function setupMocks() {
	mocks.refreshSavedPackageProjection.mockResolvedValue(undefined)
	mocks.dispatchPackageCodemodSubscriptionEvent.mockResolvedValue([])
	mocks.writePackageCodemodBranch.mockResolvedValue('commit-proposed')
	mocks.fastForwardPackageCodemodBranch.mockResolvedValue('fast_forwarded')
	mocks.resolveArtifactSourceBranchTip.mockResolvedValue(null)
	mocks.openKodyPackageMergeRequest.mockResolvedValue(undefined)
	mocks.recordKodyPackageMergeRequestHistory.mockResolvedValue(undefined)
	mocks.closeKodyPackageMergeRequest.mockResolvedValue(null)
	mocks.publishFromExternalRef.mockResolvedValue({
		status: 'published',
		published_commit: 'commit-after',
	})
	mocks.notifyKodyMigrationOwners.mockResolvedValue(undefined)
	mocks.resolveArtifactSourceHead.mockImplementation(
		async (_env: Env, repoId: string) => ({
			branch: 'main',
			commit: `commit-${repoId}`,
		}),
	)
	mocks.runRepoChecks.mockResolvedValue(checkResult(true))
	mocks.syncArtifactSourceSnapshot.mockImplementation(
		async (input: { files: Record<string, string> }) =>
			input.files['index.ts']?.includes('packageStorage()')
				? 'commit-after'
				: 'commit-reverted',
	)
}

export async function insertAppliedItems(
	db: D1Database,
	runId: string,
	items: Array<{ id: string; userId: string }>,
) {
	for (const item of items) {
		await insertPackageCodemodRunItem(db, {
			id: item.id,
			runId,
			userId: ownerIdFromStored(item.userId),
			packageId: `pkg-${item.id}`,
			kodyId: item.id,
			status: 'applied',
			beforeCommit: 'before',
			afterCommit: 'after',
		})
	}
}

export function createPriorFleetApply(db: D1Database, id: string) {
	return createPackageCodemodRun(db, {
		id,
		codemodId,
		mode: 'apply',
		scopeUserId: null,
		initiatedByUserId: 'admin-1',
		status: 'completed',
	})
}
