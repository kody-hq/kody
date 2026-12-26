import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { validatePackageAppAssetsDirectory } from '#worker/package-runtime/package-app-assets-directory.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { applyMigrations } from '#worker/test-support/account-export.ts'
import type * as KodyCommit from '#worker/package-codemods/kody-commit.ts'
import type * as PublishLock from '#worker/package-registry/package-publish-lock.ts'
import type * as NeedsApproval from '#worker/credentials/credential-needs-approval.ts'
import type * as CommunityIcon from '#worker/community/community-icon.ts'
import type * as PublishedRuntimeArtifacts from '#worker/package-runtime/published-runtime-artifacts.ts'
import type * as RepoChecks from './checks.ts'
import type * as EntitySources from './entity-sources.ts'
import type * as Follows from '#worker/follow/notify.ts'
import type * as IdentityIcon from './identity-icon.ts'
import { entitySourcesTableSql } from './entity-sources-test-schema.ts'

const mockModule = vi.hoisted(() => ({
	getKodyAuthoredPublishedCommit: vi.fn(async () => null as unknown),
	getSavedPackageById: vi.fn(async () => null as unknown),
	getEntitySourceById: vi.fn(),
	readEntitySourceById: vi.fn<typeof EntitySources.readEntitySourceById>(),
	claimEntitySourcePublishAttempt: vi.fn<
		typeof EntitySources.claimEntitySourcePublishAttempt
	>(async () => 1),
	moveEntitySourcePublishedCommit: vi.fn<
		typeof EntitySources.moveEntitySourcePublishedCommit
	>(async () => true),
	revertEntitySourcePublishedCommitTo: vi.fn<
		typeof EntitySources.revertEntitySourcePublishedCommitTo
	>(async () => true),
	notifyFollowsOfPublishedPackage: vi.fn<
		typeof Follows.notifyFollowsOfPublishedPackage
	>(async () => undefined),
	runRepoChecks: vi.fn(),
	writePublishedSourceSnapshot: vi.fn<
		typeof PublishedRuntimeArtifacts.writePublishedSourceSnapshot
	>(async () => 'snapshot-key'),
	deletePublishedSourceSnapshot: vi.fn<
		typeof PublishedRuntimeArtifacts.deletePublishedSourceSnapshot
	>(async () => undefined),
	loadPublishedSourceSnapshot: vi.fn(),
	loadPublishedSourceManifestSnapshot: vi.fn<
		typeof PublishedRuntimeArtifacts.loadPublishedSourceManifestSnapshot
	>(async () => null),
	refreshSavedPackageProjection: vi.fn(),
	refreshCommunityIconForPackagePublish: vi.fn<
		typeof CommunityIcon.refreshCommunityIconForPackagePublish
	>(async () => undefined),
	refreshIdentityIconForSource: vi.fn<
		typeof IdentityIcon.refreshIdentityIconForSource
	>(async () => undefined),
	hasPublishedRuntimeArtifacts: vi.fn<
		typeof PublishedRuntimeArtifacts.hasPublishedRuntimeArtifacts
	>(() => false),
	publishedPublishChecksAreCurrent: vi.fn<
		typeof PublishedRuntimeArtifacts.publishedPublishChecksAreCurrent
	>(async () => true),
	writePublishedPublishChecksVersion: vi.fn<
		typeof PublishedRuntimeArtifacts.writePublishedPublishChecksVersion
	>(async () => undefined),
	storePublishedCredentialNeeds: vi.fn(
		async (_input?: unknown) => null as unknown,
	),
	storePublishedCredentialStamp: vi.fn(
		async (_input?: unknown) => null as unknown,
	),
	loadLockedSavedPackage: vi.fn<typeof PublishLock.loadLockedSavedPackage>(
		async () => null,
	),
	requireCredentialNeedsApproval: vi.fn<
		typeof NeedsApproval.requireCredentialNeedsApproval
	>(async () => null),
	diffCredentialNeedsForPublish: vi.fn<
		typeof NeedsApproval.diffCredentialNeedsForPublish
	>(async () => null),
	syncActiveCommunityListingToPublishedCommit: vi.fn(
		async (_input?: unknown) => 'skipped' as const,
	),
	recordPackageAppPublisher: vi.fn(async (_input: unknown) => true),
	recordPackageAppPublisherUnknown: vi.fn(async (_input: unknown) => true),
	resolvePackageAppPublishingPerson: vi.fn(
		async (input: { personId: string | null }) => input.personId,
	),
}))

vi.mock('#worker/package-codemods/kody-commit.ts', async (importOriginal) => ({
	...(await importOriginal<typeof KodyCommit>()),
	getKodyAuthoredPublishedCommit: mockModule.getKodyAuthoredPublishedCommit,
}))

vi.mock('#worker/package-runtime/package-app-authority.ts', () => ({
	recordPackageAppPublisher: (input: unknown) =>
		mockModule.recordPackageAppPublisher(input),
	recordPackageAppPublisherUnknown: (input: unknown) =>
		mockModule.recordPackageAppPublisherUnknown(input),
	packageAppProfileIsCurrent: async () => true,
	resolvePackageAppPublishingPerson: (input: { personId: string | null }) =>
		mockModule.resolvePackageAppPublishingPerson(input),
}))

vi.mock(
	'#worker/credentials/credential-needs-approval.ts',
	async (importOriginal) => ({
		...(await importOriginal<typeof NeedsApproval>()),
		diffCredentialNeedsForPublish: mockModule.diffCredentialNeedsForPublish,
		requireCredentialNeedsApproval: (
			...args: Parameters<typeof NeedsApproval.requireCredentialNeedsApproval>
		) => mockModule.requireCredentialNeedsApproval(...args),
	}),
)

vi.mock('./entity-sources.ts', () => ({
	getEntitySourceById: (...args: Array<unknown>) =>
		mockModule.getEntitySourceById(...args),
	readEntitySourceById: (
		...args: Parameters<typeof EntitySources.readEntitySourceById>
	) => mockModule.readEntitySourceById(...args),
	claimEntitySourcePublishAttempt: (
		...args: Parameters<typeof EntitySources.claimEntitySourcePublishAttempt>
	) => mockModule.claimEntitySourcePublishAttempt(...args),
	moveEntitySourcePublishedCommit: (
		...args: Parameters<typeof EntitySources.moveEntitySourcePublishedCommit>
	) => mockModule.moveEntitySourcePublishedCommit(...args),
	revertEntitySourcePublishedCommitTo: (
		...args: Parameters<
			typeof EntitySources.revertEntitySourcePublishedCommitTo
		>
	) => mockModule.revertEntitySourcePublishedCommitTo(...args),
}))

vi.mock('#worker/follow/notify.ts', async (importOriginal) => ({
	...(await importOriginal<typeof Follows>()),
	notifyFollowsOfPublishedPackage: (
		...args: Parameters<typeof Follows.notifyFollowsOfPublishedPackage>
	) => mockModule.notifyFollowsOfPublishedPackage(...args),
}))

vi.mock('./checks.ts', () => ({
	runRepoChecks: (...args: Array<unknown>) => mockModule.runRepoChecks(...args),
}))

vi.mock('#worker/package-runtime/published-runtime-artifacts.ts', () => ({
	hasPublishedRuntimeArtifacts: (
		...args: Parameters<
			typeof PublishedRuntimeArtifacts.hasPublishedRuntimeArtifacts
		>
	) => mockModule.hasPublishedRuntimeArtifacts(...args),
	publishedPublishChecksAreCurrent: (
		...args: Parameters<
			typeof PublishedRuntimeArtifacts.publishedPublishChecksAreCurrent
		>
	) => mockModule.publishedPublishChecksAreCurrent(...args),
	writePublishedPublishChecksVersion: (
		...args: Parameters<
			typeof PublishedRuntimeArtifacts.writePublishedPublishChecksVersion
		>
	) => mockModule.writePublishedPublishChecksVersion(...args),
	loadPublishedSourceSnapshot: (...args: Array<unknown>) =>
		mockModule.loadPublishedSourceSnapshot(...args),
	loadPublishedSourceManifestSnapshot:
		mockModule.loadPublishedSourceManifestSnapshot,
	writePublishedSourceSnapshot: (
		...args: Parameters<
			typeof PublishedRuntimeArtifacts.writePublishedSourceSnapshot
		>
	) => mockModule.writePublishedSourceSnapshot(...args),
	deletePublishedSourceSnapshot: (
		...args: Parameters<
			typeof PublishedRuntimeArtifacts.deletePublishedSourceSnapshot
		>
	) => mockModule.deletePublishedSourceSnapshot(...args),
}))

vi.mock(
	'#worker/credentials/credential-needs-closure.ts',
	async (importOriginal) => {
		const actual = await importOriginal<object>()
		return {
			...actual,
			storePublishedCredentialNeeds: (input: unknown) =>
				mockModule.storePublishedCredentialNeeds(input),
		}
	},
)

vi.mock(
	'#worker/credentials/credential-stamp-store.ts',
	async (importOriginal) => {
		const actual = await importOriginal<object>()
		return {
			...actual,
			storePublishedCredentialStamp: (input: unknown) =>
				mockModule.storePublishedCredentialStamp(input),
		}
	},
)

vi.mock('#worker/package-registry/repo.ts', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getSavedPackageById: (...args: Array<unknown>) =>
		mockModule.getSavedPackageById(...(args as [])),
}))

vi.mock('#worker/package-registry/service.ts', () => ({
	refreshSavedPackageProjection: (...args: Array<unknown>) =>
		mockModule.refreshSavedPackageProjection(...args),
}))

vi.mock('#worker/community/community-icon.ts', () => ({
	refreshCommunityIconForPackagePublish: (
		...args: Parameters<
			typeof CommunityIcon.refreshCommunityIconForPackagePublish
		>
	) => mockModule.refreshCommunityIconForPackagePublish(...args),
}))

vi.mock('#worker/repo/identity-icon.ts', () => ({
	refreshIdentityIconForSource: (
		...args: Parameters<typeof IdentityIcon.refreshIdentityIconForSource>
	) => mockModule.refreshIdentityIconForSource(...args),
}))

vi.mock('#worker/community/sync-active-community-listing.ts', () => ({
	syncActiveCommunityListingToPublishedCommit: (input: unknown) =>
		mockModule.syncActiveCommunityListingToPublishedCommit(input),
}))

vi.mock(
	'#worker/package-registry/package-publish-lock.ts',
	async (importOriginal) => {
		const actual = await importOriginal<typeof PublishLock>()
		return {
			...actual,
			loadLockedSavedPackage: (
				...args: Parameters<typeof PublishLock.loadLockedSavedPackage>
			) => mockModule.loadLockedSavedPackage(...args),
		}
	},
)

const {
	finalizePublishedEntitySource,
	PublishSupersededError,
	publishFromExternalRef,
} = await import('./external-publish.ts')

const manifest = {
	name: '@scope/demo',
	exports: { '.': './src/index.ts' },
	kody: { id: 'demo', description: 'Demo' },
}
const passingChecks = {
	ok: true,
	results: [{ kind: 'manifest', ok: true, message: 'ok' }],
	manifest,
}

test.each([
	{ senderPin: {}, warn: true },
	{ senderPin: { sub: 'Acme:Push' }, warn: false },
	{ senderPin: { email: 'push-sender@acme.dev' }, warn: false },
])(
	'publishes with the expected oidc-jwt webhook notice (warn=$warn)',
	async ({ senderPin, warn }) => {
		setupPublish()
		mockModule.runRepoChecks.mockResolvedValue({
			...passingChecks,
			manifest: {
				...manifest,
				name: '@acme/push',
				kody: {
					id: 'push',
					description: 'OIDC push receiver',
					webhooks: [
						{
							name: 'pubsub-push',
							export: '.',
							verification: {
								type: 'oidc-jwt',
								issuer: 'https://idp.acme.dev',
								jwksUrl: 'https://idp.acme.dev/jwks',
								audience: 'https://hooks.example.com/acme-pubsub-push',
								...senderPin,
							},
						},
					],
				},
			},
		})
		const result = await publish()
		expect(result.status).toBe('published')
		if (warn) {
			expect(result).toHaveProperty(
				'oidc_webhook_publish_notice',
				expect.stringContaining(
					'https://kody.codes/docs/credentials#webhook-verification',
				),
			)
		} else {
			expect(result).not.toHaveProperty('oidc_webhook_publish_notice')
		}
	},
)

const kvEnv = { APP_DB: {}, BUNDLE_ARTIFACTS_KV: {} as KVNamespace } as Env

function source(overrides: Record<string, unknown> = {}) {
	return {
		id: 'source-1',
		user_id: ownerIdFromStored('user-1'),
		entity_kind: 'package',
		entity_id: 'package-1',
		repo_id: 'repo-1',
		published_commit: 'commit-old',
		indexed_commit: null,
		manifest_path: 'package.json',
		source_root: '/',
		last_external_check_at: null,
		external_check_until: null,
		created_at: '2026-05-04T00:00:00.000Z',
		updated_at: '2026-05-04T00:00:00.000Z',
		...overrides,
	}
}

function setupPublish(sourceOverrides: Record<string, unknown> = {}) {
	mockModule.readEntitySourceById.mockResolvedValue(null)
	mockModule.claimEntitySourcePublishAttempt.mockResolvedValue(1)
	mockModule.moveEntitySourcePublishedCommit.mockResolvedValue(true)
	mockModule.recordPackageAppPublisher.mockResolvedValue(true)
	mockModule.recordPackageAppPublisherUnknown.mockResolvedValue(true)
	mockModule.writePublishedSourceSnapshot.mockResolvedValue('snapshot-key')
	mockModule.deletePublishedSourceSnapshot.mockResolvedValue(undefined)
	mockModule.loadPublishedSourceSnapshot.mockResolvedValue({
		files: { 'package.json': '{}' },
	})
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(false)
	mockModule.publishedPublishChecksAreCurrent.mockResolvedValue(true)
	mockModule.writePublishedPublishChecksVersion.mockResolvedValue(undefined)
	mockModule.storePublishedCredentialNeeds.mockResolvedValue(null)
	mockModule.storePublishedCredentialStamp.mockResolvedValue(null)
	mockModule.loadLockedSavedPackage.mockResolvedValue(null)
	mockModule.requireCredentialNeedsApproval.mockResolvedValue(null)
	mockModule.diffCredentialNeedsForPublish.mockResolvedValue(null)
	mockModule.getEntitySourceById.mockResolvedValue(source(sourceOverrides))
}

function publish(
	overrides: Partial<Parameters<typeof publishFromExternalRef>[0]> = {},
) {
	return publishFromExternalRef({
		env: { APP_DB: {} } as Env,
		sourceId: 'source-1',
		userId: ownerIdFromStored('user-1'),
		newCommit: 'commit-new',
		isFastForward: async () => true,
		workspace: {
			readFile: vi.fn(async () => '{}'),
			glob: vi.fn(async () => []),
		},
		files: { 'package.json': '{}' },
		baseUrl: 'https://kody.test',
		...overrides,
	})
}

test.each<[string, string | null, string | null, boolean]>([
	['first publish', null, 'SECOND', true],
	['unchanged', 'FIRST', 'FIRST', false],
	['replaced', 'FIRST', 'SECOND', true],
	[
		'duplicate added while another site is removed',
		'FIRST,SECOND',
		'FIRST,FIRST',
		true,
	],
	['inert text', null, null, false],
	['explicit literal opt-out', null, 'OFF', false],
	['unreadable baseline', '', 'SECOND', false],
])(
	'legacy placeholder gate: %s',
	async (_scenario, previous, next, blocked) => {
		setupPublish({
			published_commit: previous === null ? null : 'commit-not-serving',
			serving_commit: previous === null ? null : 'commit-serving',
		})
		mockModule.runRepoChecks.mockResolvedValue(passingChecks)
		const files = (key: string | null) => ({
			'package.json': JSON.stringify(manifest),
			'src/index.ts':
				key === 'OFF'
					? 'export const run = () => fetch("https://example.test", { headers: { "x-kody-secret-resolution": "off", Authorization: "Bearer {{secret:FIRST}}" } })'
					: key
						? key
								.split(',')
								.map(
									(name, index) =>
										`export const send${index} = () => fetch("https://example.test", { headers: { Authorization: "Bearer {{secret:${name}}}" } })`,
								)
								.join('\n')
						: 'const example = "Example: {{secret:FIRST}}"; export const help = () => "Help"',
		})
		mockModule.loadPublishedSourceSnapshot.mockResolvedValue(
			previous ? { files: files(previous) } : null,
		)
		const beforeFinalize = vi.fn(async () => {})
		const pending = publish({ files: files(next), beforeFinalize })
		if (blocked) {
			await expect(pending).rejects.toThrow(
				/Publish adds 1 executable legacy credential placeholder site.*adminPackageCodemodDryRun/,
			)
			expect(beforeFinalize).not.toHaveBeenCalled()
			expect(mockModule.writePublishedSourceSnapshot).not.toHaveBeenCalled()
			expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()
		} else {
			const result = await pending
			expect(result.status).toBe('published')
			if (next && next !== 'OFF') {
				expect(result).toHaveProperty(
					'legacy_placeholder_publish_notice',
					expect.stringContaining('adminPackageCodemodDryRun'),
				)
			} else {
				expect(result).not.toHaveProperty('legacy_placeholder_publish_notice')
			}
		}
		if (previous !== null) {
			expect(mockModule.loadPublishedSourceSnapshot).toHaveBeenCalledWith(
				expect.objectContaining({
					source: expect.objectContaining({
						published_commit: 'commit-serving',
					}),
				}),
			)
		}
	},
)

const assetAppManifest = {
	...manifest,
	kody: {
		...manifest.kody,
		app: { entry: './src/index.ts', assets: './public' },
	},
}

test.each(['local build', 'tracked assets'] as const)(
	'a push missing assets keeps the release live until publishing with %s',
	async (assetSource) => {
		setupPublish()
		using sqlite = new DatabaseSync(':memory:')
		sqlite.exec(entitySourcesTableSql)
		sqlite.exec(`
		INSERT INTO entity_sources (
			id, user_id, entity_kind, entity_id, repo_id, published_commit,
			serving_commit, assets_manifest_digest, manifest_path, created_at, updated_at
		) VALUES (
			'source-1', 'user-1', 'package', 'package-1', 'repo-1', 'commit-old',
			'commit-old', 'assets-old', 'package.json', 'now', 'now'
		)
	`)
		const db = createD1FromSqlite(sqlite)
		const {
			getEntitySourceById,
			readEntitySourceById,
			claimEntitySourcePublishAttempt,
			moveEntitySourcePublishedCommit,
			advanceEntitySourceServingCommit,
		} = await vi.importActual<typeof EntitySources>('./entity-sources.ts')
		const readSource = () => readEntitySourceById(db, 'source-1')
		mockModule.getEntitySourceById.mockImplementation(readSource)
		const getManifest = vi.fn(async () => ({
			json: async () => ({ directory: 'public', immutable: [] }),
		}))
		const env = {
			APP_DB: db,
			REPO_SESSION_BLOBS: { get: getManifest },
		} as unknown as Env
		const before = await getEntitySourceById(db, 'source-1')
		const files = {
			'package.json': JSON.stringify(assetAppManifest),
			'shell.html':
				'<script type="module" src="/_assets/assets/new.js"></script>',
		}
		function checkAppAssets(sourceFiles: Record<string, string>) {
			mockModule.runRepoChecks.mockImplementationOnce(
				async ({ externalAssetDirectory }) => {
					const check = validatePackageAppAssetsDirectory({
						assetsDirectory:
							externalAssetDirectory === 'public' ? null : 'public',
						sourceFiles,
					})
					return {
						...passingChecks,
						ok: check.ok,
						results: [...passingChecks.results, { kind: 'bundle', ...check }],
						manifest: assetAppManifest,
					}
				},
			)
		}
		checkAppAssets(files)
		await expect(
			publish({ env, files, reconciledPush: true }),
		).resolves.toMatchObject({
			status: 'checks_failed',
			failed_checks: [
				{
					message: expect.stringContaining(
						'kody package publish --build local',
					),
				},
			],
		})
		expect(getManifest).not.toHaveBeenCalled()
		expect(await readSource()).toEqual(before)

		mockModule.readEntitySourceById.mockImplementationOnce(readEntitySourceById)
		mockModule.claimEntitySourcePublishAttempt.mockImplementationOnce(
			claimEntitySourcePublishAttempt,
		)
		mockModule.moveEntitySourcePublishedCommit.mockImplementationOnce(
			moveEntitySourcePublishedCommit,
		)
		const tracked = assetSource === 'tracked assets'
		const publishedFiles = tracked
			? { ...files, 'public/assets/new.js': 'export {}' }
			: files
		checkAppAssets(publishedFiles)
		if (!tracked) {
			mockModule.getSavedPackageById.mockResolvedValueOnce({
				isInternetVisible: false,
			})
		}
		mockModule.refreshSavedPackageProjection.mockImplementationOnce(
			async () => {
				expect(await readSource()).toMatchObject({
					published_commit: 'commit-new',
					serving_commit: 'commit-old',
					assets_manifest_digest: 'assets-old',
					pending_assets_digest: tracked ? '' : 'assets-new',
				})
				expect(
					await advanceEntitySourceServingCommit(db, {
						id: 'source-1',
						userId: ownerIdFromStored('user-1'),
						commit: 'commit-new',
					}),
				).toBe(true)
			},
		)
		await expect(
			publish({
				env,
				files: publishedFiles,
				...(tracked
					? { reconciledPush: true }
					: { assetsDigest: 'assets-new' }),
			}),
		).resolves.toMatchObject({
			status: 'published',
		})
		if (tracked) expect(getManifest).not.toHaveBeenCalled()
		else
			expect(getManifest).toHaveBeenCalledExactlyOnceWith(
				'package-assets/v1/package-1/manifests/assets-new',
			)
		const serving = await readSource()
		expect(serving).toMatchObject({
			published_commit: 'commit-new',
			serving_commit: 'commit-new',
		})
		expect(serving?.assets_manifest_digest).toBe(
			tracked ? undefined : 'assets-new',
		)
	},
)

test('reconciled pushes still publish apps with tracked assets', async () => {
	setupPublish()
	mockModule.runRepoChecks.mockResolvedValue({
		...passingChecks,
		manifest: assetAppManifest,
	})
	await expect(
		publish({
			reconciledPush: true,
			files: {
				'package.json': JSON.stringify(assetAppManifest),
				'public/app.js': 'export {}',
			},
		}),
	).resolves.toMatchObject({
		status: 'published',
		published_commit: 'commit-new',
	})
})

test.each([false, true])(
	'public assets require rollout permission even on a resumed publish (pending=%s)',
	async (pending) => {
		mockModule.claimEntitySourcePublishAttempt.mockClear()
		setupPublish(pending ? { pending_assets_digest: 'next' } : {})
		mockModule.runRepoChecks.mockResolvedValueOnce({
			...passingChecks,
			manifest: {
				...manifest,
				kody: {
					...manifest.kody,
					app: { entry: './src/index.ts', assets: './dist' },
				},
			},
		})
		mockModule.getSavedPackageById.mockResolvedValueOnce({
			isInternetVisible: true,
		})
		const env = {
			APP_DB: {},
			REPO_SESSION_BLOBS: {
				get: async () => ({
					json: async () => ({ directory: 'dist', immutable: [] }),
				}),
			},
		} as unknown as Env
		await expect(
			publish({
				env,
				...(pending ? { newCommit: 'commit-old' } : { assetsDigest: 'next' }),
			}),
		).rejects.toThrow(/Public asset uploads require build-providers/)
		expect(mockModule.claimEntitySourcePublishAttempt).not.toHaveBeenCalled()
	},
)

test('platform external publishes can keep app capability gaps advisory', async () => {
	setupPublish()
	mockModule.runRepoChecks.mockImplementation(async (input) =>
		input.enforceAppCapabilities === false
			? passingChecks
			: {
					...passingChecks,
					ok: false,
					results: [
						{
							kind: 'capabilities',
							ok: false,
							message: 'Undeclared secretList call',
						},
					],
				},
	)

	expect((await publish()).status).toBe('checks_failed')
	expect((await publish({ enforceAppCapabilities: false })).status).toBe(
		'published',
	)
})

test('publishes an external fast-forward ref after checks pass', async () => {
	setupPublish({ external_check_until: '2026-05-04T04:00:00.000Z' })
	mockModule.runRepoChecks.mockResolvedValue(passingChecks)
	const phaseTimings = { clone_ms: 9 }

	const published = await publish({
		phaseTimings,
		deferBundleCheckToRebuild: true,
	})

	expect(published.status).toBe('published')
	expect(mockModule.runRepoChecks).toHaveBeenCalledWith(
		expect.objectContaining({ phaseTimings, deferBundleCheckToRebuild: true }),
	)
	expect(mockModule.moveEntitySourcePublishedCommit).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			id: 'source-1',
			publishedCommit: 'commit-new',
		}),
	)
	// A newer push may have reopened the reconcile horizon while this
	// publish ran, so publishing leaves it to the reconcile scan.
	expect(
		mockModule.moveEntitySourcePublishedCommit.mock.calls[0]?.[1],
	).not.toHaveProperty('externalCheckUntil')
	// A successful package publish refreshes the community listing icon so
	// updated community-icon.* files become publicly visible without a
	// community republish.
	expect(mockModule.refreshCommunityIconForPackagePublish).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('user-1'),
			packageId: 'package-1',
			publishedCommit: 'commit-new',
		}),
	)
	expect(mockModule.refreshIdentityIconForSource).toHaveBeenCalledWith(
		expect.objectContaining({ iconCommit: 'commit-new', indexLiveHead: false }),
	)

	setupPublish()
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	const sourceFiles = {
		'package.json': '{"name":"@scope/demo"}',
		'src/index.ts': 'export default async () => null',
	}
	mockModule.runRepoChecks.mockResolvedValue({ ...passingChecks, sourceFiles })

	const withRuntimeArtifacts = await publish({ env: kvEnv, files: undefined })

	expect(withRuntimeArtifacts.status).toBe('published')
	expect(mockModule.writePublishedSourceSnapshot).toHaveBeenCalledWith(
		expect.objectContaining({ files: sourceFiles }),
	)

	// Explicit files win over the UTF-8 check walk (PNG magic must stay 0x89).
	const { bytesToLatin1String } =
		await import('#universal/package-file-media.ts')
	const pngLatin1 = bytesToLatin1String(
		Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	)
	const utf8Corrupted = new TextDecoder().decode(
		Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	)
	setupPublish()
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.runRepoChecks.mockResolvedValue({
		...passingChecks,
		sourceFiles: { ...sourceFiles, 'public/mark.png': utf8Corrupted },
	})
	const binarySafe = await publish({
		env: kvEnv,
		files: { ...sourceFiles, 'public/mark.png': pngLatin1 },
	})
	expect(binarySafe.status).toBe('published')
	expect(mockModule.writePublishedSourceSnapshot).toHaveBeenCalledWith(
		expect.objectContaining({
			files: expect.objectContaining({ 'public/mark.png': pngLatin1 }),
		}),
	)
})

test('publish snapshot, credential scans, and finalize skip .kodyignore matches', async () => {
	setupPublish()
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.runRepoChecks.mockResolvedValue(passingChecks)
	const files = {
		'package.json': '{"name":"@example/demo"}',
		'.kodyignore': 'fixtures/\n',
		'src/index.ts': 'export default async () => null',
		'fixtures/large.ts': 'export const data = []',
	}
	const kept = {
		'package.json': files['package.json'],
		'.kodyignore': files['.kodyignore'],
		'src/index.ts': files['src/index.ts'],
	}

	await expect(publish({ env: kvEnv, files })).resolves.toMatchObject({
		status: 'published',
	})

	expect(mockModule.writePublishedSourceSnapshot).toHaveBeenCalledWith(
		expect.objectContaining({ files: kept }),
	)
	expect(mockModule.storePublishedCredentialNeeds).toHaveBeenCalledWith(
		expect.objectContaining({ files: kept }),
	)
	expect(mockModule.storePublishedCredentialStamp).toHaveBeenCalledWith(
		expect.objectContaining({ files: kept }),
	)
})

test('clone-path publish matches .kodyignore against the repo-relative source root', async () => {
	setupPublish({ source_root: '/packages/demo/' })
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.runRepoChecks.mockResolvedValue(passingChecks)
	const files = {
		'README.md': '# repo\n',
		'packages/demo/package.json': '{"name":"@example/demo"}',
		'packages/demo/.kodyignore': 'fixtures/\n',
		'packages/demo/src/index.ts': 'export default async () => null',
		'packages/demo/fixtures/large.ts': 'export const data = []',
	}
	const { 'packages/demo/fixtures/large.ts': _ignored, ...kept } = files

	await expect(
		publish({ env: kvEnv, files, sourceRoot: '/repo/packages/demo' }),
	).resolves.toMatchObject({ status: 'published' })

	expect(mockModule.writePublishedSourceSnapshot).toHaveBeenCalledWith(
		expect.objectContaining({ files: kept }),
	)
})

test('workspace-path publish stores check files keyed from the repo root', async () => {
	setupPublish({
		source_root: '/packages/demo/',
		manifest_path: 'packages/demo/package.json',
	})
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.runRepoChecks.mockResolvedValue({
		...passingChecks,
		sourceFiles: {
			'package.json': '{"name":"@example/demo"}',
			'src/index.ts': 'export default async () => null',
		},
	})

	await expect(
		publish({ env: kvEnv, files: undefined }),
	).resolves.toMatchObject({ status: 'published' })

	expect(mockModule.writePublishedSourceSnapshot).toHaveBeenCalledWith(
		expect.objectContaining({
			files: {
				'packages/demo/package.json': '{"name":"@example/demo"}',
				'packages/demo/src/index.ts': 'export default async () => null',
			},
		}),
	)
})

test('returns no-op when commit is already current', async () => {
	setupPublish()
	mockModule.loadPublishedSourceSnapshot.mockResolvedValue({
		files: { 'package.json': '{"key":"{{secret:LIVE}}"}' },
	})
	const alreadyPublished = {
		status: 'already_published',
		published_commit: 'commit-old',
		legacy_placeholder_publish_notice: expect.stringContaining(
			'adminPackageCodemodDryRun',
		),
	}

	await expect(
		publish({ newCommit: 'commit-old', files: {} }),
	).resolves.toEqual(alreadyPublished)
	await expect(
		publish({
			newCommit: 'commit-old',
			files: {},
			isFastForward: async () => {
				throw new Error('must not check ancestry when already published')
			},
		}),
	).resolves.toEqual(alreadyPublished)
	expect(mockModule.runRepoChecks).not.toHaveBeenCalled()
	expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()
})

test('a current-check publish retry recovers the supplier alias warning from the published manifest', async () => {
	setupPublish()
	mockModule.loadPublishedSourceManifestSnapshot.mockResolvedValueOnce({
		version: 1,
		sourceId: 'source-1',
		publishedCommit: 'commit-old',
		manifestPath: 'package.json',
		createdAt: '2026-05-04T00:00:00.000Z',
		manifestContent: JSON.stringify({
			...manifest,
			kody: {
				...manifest.kody,
				credentials: {
					calendar: {
						description: 'Read calendar.',
						ownerCredentialForVisitors: true,
					},
				},
			},
		}),
	})

	await expect(
		publish({ newCommit: 'commit-old', files: {} }),
	).resolves.toEqual({
		status: 'already_published',
		published_commit: 'commit-old',
		credential_supplier_alias_notice: expect.stringContaining(
			'ownerCredentialForVisitors is deprecated',
		),
	})
	expect(mockModule.loadPublishedSourceManifestSnapshot).toHaveBeenCalledWith(
		expect.objectContaining({
			source: expect.objectContaining({ published_commit: 'commit-old' }),
		}),
	)
	expect(mockModule.runRepoChecks).not.toHaveBeenCalled()
	expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()
})

test('same-commit republish re-runs checks when stored checker version is stale', async () => {
	setupPublish()
	mockModule.publishedPublishChecksAreCurrent.mockResolvedValue(false)
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.storePublishedCredentialStamp.mockResolvedValue({
		stamp: { version: 1, keys: [], depStamps: [], stampHash: 'hash' },
		files: { 'package.json': JSON.stringify(manifest) },
	})
	mockModule.runRepoChecks.mockResolvedValue({
		...passingChecks,
		sourceFiles: { 'package.json': JSON.stringify(manifest) },
	})

	const result = await publish({
		newCommit: 'commit-old',
		files: { 'package.json': JSON.stringify(manifest) },
	})
	expect(result).toMatchObject({
		status: 'already_published',
		published_commit: 'commit-old',
		checks_rerun: true,
	})
	expect(result).toEqual(
		expect.objectContaining({
			message: expect.stringMatching(/re-run|older checker/i),
		}),
	)
	expect(mockModule.runRepoChecks).toHaveBeenCalled()
	expect(mockModule.storePublishedCredentialStamp).toHaveBeenCalled()
	expect(mockModule.writePublishedPublishChecksVersion).toHaveBeenCalledWith(
		expect.objectContaining({
			sourceId: 'source-1',
			publishedCommit: 'commit-old',
		}),
	)
	// Finishes the live tip's finalize without re-recording its publisher.
	expect(mockModule.moveEntitySourcePublishedCommit).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({ publishedCommit: 'commit-old' }),
	)
	expect(mockModule.refreshSavedPackageProjection).toHaveBeenCalled()
	expect(mockModule.recordPackageAppPublisher).not.toHaveBeenCalled()
})

test('publishing an external ref without a requester preserves the app publisher', async () => {
	setupPublish()
	mockModule.runRepoChecks.mockResolvedValue(passingChecks)
	let appPublisher: string | null = 'existing-publisher'
	mockModule.recordPackageAppPublisher.mockImplementation(
		async (input: unknown) => {
			appPublisher = (input as { personId: string }).personId
			return true
		},
	)
	mockModule.recordPackageAppPublisherUnknown.mockImplementation(async () => {
		appPublisher = null
		return true
	})

	await publish()

	expect(appPublisher).toBe('existing-publisher')
	expect(mockModule.recordPackageAppPublisher).not.toHaveBeenCalled()
	expect(mockModule.recordPackageAppPublisherUnknown).not.toHaveBeenCalled()
})

test('an explicitly unknown external publisher clears app publisher attribution', async () => {
	setupPublish()
	mockModule.runRepoChecks.mockResolvedValue(passingChecks)
	let appPublisher: string | null = 'existing-publisher'
	mockModule.recordPackageAppPublisherUnknown.mockImplementation(async () => {
		appPublisher = null
		return true
	})

	await publish({ requestedByUserId: null })

	expect(appPublisher).toBeNull()
	expect(mockModule.recordPackageAppPublisherUnknown).toHaveBeenCalled()
})

test('same-commit republish of an app reconciles its profile even when checks are current', async () => {
	setupPublish()
	mockModule.getSavedPackageById.mockResolvedValue({ hasApp: true })
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.storePublishedCredentialStamp.mockResolvedValue({
		stamp: { version: 1, keys: [], depStamps: [], stampHash: 'hash' },
		files: { 'package.json': JSON.stringify(manifest) },
	})
	mockModule.runRepoChecks.mockResolvedValue({
		...passingChecks,
		sourceFiles: { 'package.json': JSON.stringify(manifest) },
	})

	// An admin repair has no publisher to reconcile as, so it stays a no-op.
	await expect(
		publish({
			newCommit: 'commit-old',
			files: { 'package.json': JSON.stringify(manifest) },
			requestedByUserId: null,
		}),
	).resolves.toEqual({
		status: 'already_published',
		published_commit: 'commit-old',
	})
	// A credential saved since the last publish changes what the app needs.
	const result = await publish({
		newCommit: 'commit-old',
		files: { 'package.json': JSON.stringify(manifest) },
		requestedByUserId: 'person-1',
	})
	expect(result).toMatchObject({
		status: 'already_published',
		published_commit: 'commit-old',
		checks_rerun: true,
		message: expect.stringMatching(/profile was reconciled/),
	})
	expect(mockModule.refreshSavedPackageProjection).toHaveBeenCalled()
	mockModule.getSavedPackageById.mockResolvedValue(null)
})

test('a same-commit retry ignores a seal from an earlier visit to that commit', async () => {
	// Publish A, publish B, move back to A, then lose D1's response before
	// projection. A's earlier seal matches the commit and checker version.
	setupPublish({
		published_commit: 'commit-new',
		serving_commit: 'commit-old',
		published_attempt: 3,
		publish_attempt_seq: 3,
	})
	mockModule.claimEntitySourcePublishAttempt.mockResolvedValue(4)
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.publishedPublishChecksAreCurrent.mockImplementationOnce(
		async ({ publishedAttempt }) =>
			publishedAttempt === undefined || publishedAttempt === 1,
	)
	mockModule.storePublishedCredentialStamp.mockResolvedValue({
		stamp: { version: 1, keys: [], depStamps: [], stampHash: 'hash' },
		files: { 'package.json': JSON.stringify(manifest) },
	})
	mockModule.runRepoChecks.mockResolvedValue({
		...passingChecks,
		sourceFiles: { 'package.json': JSON.stringify(manifest) },
	})
	const result = await publish({
		expectedPublishedCommit: 'commit-old',
		files: { 'package.json': JSON.stringify(manifest) },
	})
	expect(result).toMatchObject({
		status: 'already_published',
		checks_rerun: true,
	})
	expect(mockModule.refreshSavedPackageProjection).toHaveBeenCalledTimes(1)
	expect(mockModule.writePublishedPublishChecksVersion).toHaveBeenCalledWith(
		expect.objectContaining({
			publishedCommit: 'commit-new',
			publishedAttempt: 4,
		}),
	)
})

test('storage failure after the pointer advances leaves the commit unsealed and a same-commit retry finishes it', async () => {
	setupPublish()
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.storePublishedCredentialStamp.mockResolvedValue({
		stamp: { version: 1, keys: [], depStamps: [], stampHash: 'hash' },
		files: { 'package.json': JSON.stringify(manifest) },
	})
	mockModule.runRepoChecks.mockResolvedValue({
		...passingChecks,
		sourceFiles: { 'package.json': JSON.stringify(manifest) },
	})
	// The pointer write lands, then the isolate dies: projection fails and the
	// revert cannot run, so published_commit stays on the new commit.
	mockModule.moveEntitySourcePublishedCommit.mockResolvedValueOnce(true)
	mockModule.revertEntitySourcePublishedCommitTo.mockRejectedValueOnce(
		new Error('storage unavailable'),
	)
	mockModule.refreshSavedPackageProjection.mockRejectedValueOnce(
		new Error('storage unavailable'),
	)

	await expect(
		publish({
			newCommit: 'commit-new',
			files: { 'package.json': JSON.stringify(manifest) },
		}),
	).rejects.toThrow('storage unavailable')
	expect(mockModule.moveEntitySourcePublishedCommit).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({ publishedCommit: 'commit-new' }),
	)
	expect(mockModule.writePublishedPublishChecksVersion).not.toHaveBeenCalled()

	vi.clearAllMocks()
	setupPublish({ published_commit: 'commit-new' })
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.publishedPublishChecksAreCurrent.mockResolvedValue(false)
	mockModule.storePublishedCredentialStamp.mockResolvedValue({
		stamp: { version: 1, keys: [], depStamps: [], stampHash: 'hash' },
		files: { 'package.json': JSON.stringify(manifest) },
	})
	mockModule.runRepoChecks.mockResolvedValue({
		...passingChecks,
		sourceFiles: { 'package.json': JSON.stringify(manifest) },
	})
	mockModule.moveEntitySourcePublishedCommit.mockResolvedValue(true)
	mockModule.refreshSavedPackageProjection.mockResolvedValue(undefined)

	await expect(
		publish({
			newCommit: 'commit-new',
			files: { 'package.json': JSON.stringify(manifest) },
		}),
	).resolves.toMatchObject({
		status: 'already_published',
		published_commit: 'commit-new',
		checks_rerun: true,
	})
	expect(mockModule.storePublishedCredentialStamp).toHaveBeenCalled()
	expect(mockModule.refreshSavedPackageProjection).toHaveBeenCalled()
	expect(mockModule.writePublishedPublishChecksVersion).toHaveBeenCalledWith(
		expect.objectContaining({
			sourceId: 'source-1',
			publishedCommit: 'commit-new',
		}),
	)
})

test('finalize seals the checker version only after projection succeeds', async () => {
	const callOrder: Array<string> = []
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.writePublishedSourceSnapshot.mockResolvedValue('snapshot-key')
	mockModule.moveEntitySourcePublishedCommit.mockResolvedValue(true)
	mockModule.storePublishedCredentialStamp.mockResolvedValue({
		stamp: { version: 1, keys: [], depStamps: [], stampHash: 'hash' },
		files: { 'package.json': '{}' },
	})
	mockModule.refreshSavedPackageProjection.mockImplementation(async () => {
		callOrder.push('refreshSavedPackageProjection')
	})
	mockModule.writePublishedPublishChecksVersion.mockImplementation(async () => {
		callOrder.push('writePublishedPublishChecksVersion')
	})

	await finalizePublishedEntitySource({
		env: kvEnv,
		source: source() as ReturnType<typeof source> & { entity_kind: 'package' },
		publishedCommit: 'commit-new',
		files: { 'package.json': '{}' },
		baseUrl: 'https://kody.test',
	})

	expect(callOrder).toEqual([
		'refreshSavedPackageProjection',
		'writePublishedPublishChecksVersion',
	])
})

test('same-commit republish with stale checker returns checks_failed when checks fail', async () => {
	setupPublish()
	mockModule.publishedPublishChecksAreCurrent.mockResolvedValue(false)
	mockModule.runRepoChecks.mockResolvedValue({
		ok: false,
		results: [
			{ kind: 'credential-patterns', ok: false, message: 'stamp failed' },
		],
		manifest,
		sourceFiles: { 'package.json': JSON.stringify(manifest) },
	})

	await expect(
		publish({
			newCommit: 'commit-old',
			files: { 'package.json': JSON.stringify(manifest) },
		}),
	).resolves.toMatchObject({
		status: 'checks_failed',
	})
	expect(mockModule.writePublishedPublishChecksVersion).not.toHaveBeenCalled()
	expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()
})

test('non-fast-forward publish requires allowForce, destructive confirmation, and a restorable backup snapshot', async () => {
	setupPublish()
	const rewrite = {
		newCommit: 'commit-rewritten',
		isFastForward: async () => false,
	}

	await expect(publish({ ...rewrite, files: {} })).resolves.toMatchObject({
		status: 'not_fast_forward',
		previous_commit: 'commit-old',
		published_commit: 'commit-rewritten',
		message: expect.stringContaining(
			'git merge --allow-unrelated-histories commit-old',
		),
	})
	mockModule.getKodyAuthoredPublishedCommit.mockResolvedValueOnce({
		commit: 'commit-old',
		codemod_id: '0014-seal-credential-stamps',
		written_at: '2026-10-16T00:00:00.000Z',
	})
	const kodyRejection = await publish({ ...rewrite, files: {} })
	expect(kodyRejection).toMatchObject({ status: 'not_fast_forward' })
	expect(
		kodyRejection.status === 'not_fast_forward' && kodyRejection.message,
	).toContain(
		'Kody wrote commit-old to this package (codemod 0014-seal-credential-stamps',
	)
	expect(mockModule.runRepoChecks).not.toHaveBeenCalled()
	expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()

	await expect(publish({ ...rewrite, allowForce: true })).rejects.toThrow(
		'confirm_destructive_overwrite',
	)

	const confirmed = {
		...rewrite,
		allowForce: true,
		destructiveOverwriteConfirmed: true,
	}
	mockModule.loadPublishedSourceSnapshot.mockResolvedValueOnce(null)
	await expect(publish(confirmed)).rejects.toThrow(
		'Stop and report this source recovery problem',
	)

	mockModule.runRepoChecks.mockResolvedValue(passingChecks)
	await expect(publish(confirmed)).resolves.toEqual(
		expect.objectContaining({
			status: 'published',
			previous_commit: 'commit-old',
			published_commit: 'commit-rewritten',
		}),
	)
	expect(mockModule.runRepoChecks).toHaveBeenCalledTimes(1)
	expect(mockModule.moveEntitySourcePublishedCommit).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			id: 'source-1',
			publishedCommit: 'commit-rewritten',
		}),
	)
})

test('rechecks fast-forward against the latest source row before publishing', async () => {
	setupPublish({ published_commit: 'commit-concurrent' })

	await expect(
		publish({
			files: {},
			isFastForward: async ({ previousCommit }) =>
				previousCommit === 'commit-old',
		}),
	).resolves.toMatchObject({
		status: 'not_fast_forward',
		previous_commit: 'commit-concurrent',
		published_commit: 'commit-new',
	})
	expect(mockModule.runRepoChecks).not.toHaveBeenCalled()
	expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()
})

test('check failure leaves D1 untouched', async () => {
	setupPublish()
	mockModule.runRepoChecks.mockResolvedValue({
		ok: false,
		results: [
			{ kind: 'manifest', ok: true, message: 'ok' },
			{ kind: 'typecheck', ok: false, message: 'bad type' },
		],
		manifest,
	})

	await expect(publish({ files: {}, runId: 'run-1' })).resolves.toEqual({
		status: 'checks_failed',
		failed_checks: [{ kind: 'typecheck', ok: false, message: 'bad type' }],
		manifest,
		run_id: 'run-1',
	})
	expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()
})

test.each(['team', 'personal'] as const)(
	'external publish refuses a job below the credit-wallet Pro floor before finalize for a %s org',
	async (orgKind) => {
		using sqlite = new DatabaseSync(':memory:')
		applyMigrations(sqlite)
		const userId = ownerIdFromStored('a'.repeat(64))
		sqlite
			.prepare(
				`INSERT INTO orgs (id, slug, stripe_plan, stripe_credits_eligible, created_at, updated_at)
			 VALUES (?, 'publisher', 'pro', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
			)
			.run(userId)
		if (orgKind === 'personal') {
			sqlite
				.prepare(
					`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id)
				 VALUES ('publisher', 'publisher@example.com', 'hash', ?, ?)`,
				)
				.run('b'.repeat(64), userId)
		}
		setupPublish({ user_id: userId })
		const { runRepoChecks } =
			await vi.importActual<typeof RepoChecks>('./checks.ts')
		mockModule.runRepoChecks.mockImplementationOnce(runRepoChecks)
		const files = {
			'package.json': JSON.stringify({
				...manifest,
				kody: {
					...manifest.kody,
					jobs: {
						poll: {
							entry: './src/index.ts',
							schedule: { type: 'cron', expression: '*/5 * * * *' },
						},
					},
				},
			}),
		}
		const beforeFinalize = vi.fn()
		const readChanges = () => sqlite.prepare('SELECT total_changes()').get()
		const before = readChanges()
		const result = await publish({
			env: { APP_DB: createD1FromSqlite(sqlite) } as Env,
			userId,
			files,
			workspace: {
				readFile: async () => files['package.json'],
				glob: async () => [],
			},
			beforeFinalize,
		})

		expect(result).toMatchObject({
			status: 'checks_failed',
			failed_checks: [
				{
					kind: 'manifest',
					ok: false,
					message:
						'kody.jobs.poll.schedule: Your "pro" plan cannot run jobs more often than every 15 minutes. Space this job out.',
				},
			],
		})
		expect(beforeFinalize).not.toHaveBeenCalled()
		expect(mockModule.claimEntitySourcePublishAttempt).not.toHaveBeenCalled()
		expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()
		expect(readChanges()).toEqual(before)
	},
)

test.each([null, 'new-publisher'])(
	'a stamp staging failure preserves the live commit and publisher (requester: %s)',
	async (requestedByUserId) => {
		setupPublish()
		mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
		mockModule.runRepoChecks.mockResolvedValue(passingChecks)
		let appPublisher: string | null = 'existing-publisher'
		mockModule.recordPackageAppPublisherUnknown.mockImplementation(async () => {
			appPublisher = null
			return true
		})
		mockModule.storePublishedCredentialStamp.mockRejectedValueOnce(
			new Error('stamp staging failed'),
		)

		await expect(publish({ env: kvEnv, requestedByUserId })).rejects.toThrow(
			'stamp staging failed',
		)
		expect(appPublisher).toBe('existing-publisher')
		expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()
		expect(mockModule.resolvePackageAppPublishingPerson).not.toHaveBeenCalled()
		expect(mockModule.recordPackageAppPublisher).not.toHaveBeenCalled()
		expect(mockModule.recordPackageAppPublisherUnknown).not.toHaveBeenCalled()
		expect(mockModule.refreshSavedPackageProjection).not.toHaveBeenCalled()
		expect(mockModule.deletePublishedSourceSnapshot).not.toHaveBeenCalled()
	},
)

test('publishFromExternalRef fails when projection refresh fails after commit', async () => {
	setupPublish()
	mockModule.runRepoChecks.mockResolvedValue(passingChecks)
	mockModule.refreshSavedPackageProjection.mockRejectedValueOnce(
		new Error('projection failed'),
	)

	await expect(publish()).rejects.toThrow('projection failed')
	expect(mockModule.revertEntitySourcePublishedCommitTo).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			attempt: 1,
			previousCommit: 'commit-old',
		}),
	)
	// Failed publishes must not invalidate community icon caches.
	expect(
		mockModule.refreshCommunityIconForPackagePublish,
	).not.toHaveBeenCalled()

	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.refreshSavedPackageProjection.mockRejectedValueOnce(
		new Error('projection unavailable'),
	)

	await expect(publish({ env: kvEnv })).rejects.toThrow(
		'projection unavailable',
	)
	expect(mockModule.writePublishedSourceSnapshot).toHaveBeenCalled()
	expect(mockModule.deletePublishedSourceSnapshot).not.toHaveBeenCalled()
})

test('same-commit finalize keeps the live snapshot when projection fails', async () => {
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.writePublishedSourceSnapshot.mockResolvedValue('snapshot-key')
	mockModule.deletePublishedSourceSnapshot.mockClear()
	mockModule.refreshSavedPackageProjection.mockRejectedValueOnce(
		new Error('projection unavailable'),
	)

	await expect(
		finalizePublishedEntitySource({
			env: kvEnv,
			source: source({
				published_commit: 'commit-same',
			}) as ReturnType<typeof source> & { entity_kind: 'package' },
			publishedCommit: 'commit-same',
			files: { 'package.json': '{}' },
			baseUrl: 'https://kody.test',
		}),
	).rejects.toThrow('projection unavailable')

	expect(mockModule.writePublishedSourceSnapshot).toHaveBeenCalled()
	expect(mockModule.deletePublishedSourceSnapshot).not.toHaveBeenCalled()
	expect(mockModule.revertEntitySourcePublishedCommitTo).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			attempt: 1,
			previousCommit: 'commit-same',
		}),
	)
})

test('finalize stops when its expected published pointer was superseded', async () => {
	setupPublish()
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	let livePublishedCommit = 'commit-c2'
	mockModule.moveEntitySourcePublishedCommit.mockImplementationOnce(
		async (_db, input) => {
			if (input.expectedCommit !== livePublishedCommit) return false
			livePublishedCommit = input.publishedCommit
			return true
		},
	)

	await expect(
		finalizePublishedEntitySource({
			env: kvEnv,
			source: source({ published_commit: 'commit-p0' }) as ReturnType<
				typeof source
			> & { entity_kind: 'package' },
			publishedCommit: 'commit-a',
			files: { 'package.json': '{}' },
			baseUrl: 'https://kody.test',
		}),
	).rejects.toBeInstanceOf(PublishSupersededError)

	expect(livePublishedCommit).toBe('commit-c2')
	expect(mockModule.moveEntitySourcePublishedCommit).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			expectedCommit: 'commit-p0',
			publishedCommit: 'commit-a',
			attempt: 1,
		}),
	)
	expect(mockModule.refreshSavedPackageProjection).not.toHaveBeenCalled()
	expect(
		mockModule.syncActiveCommunityListingToPublishedCommit,
	).not.toHaveBeenCalled()
	expect(mockModule.notifyFollowsOfPublishedPackage).not.toHaveBeenCalled()
	expect(mockModule.writePublishedPublishChecksVersion).not.toHaveBeenCalled()
	expect(mockModule.deletePublishedSourceSnapshot).not.toHaveBeenCalled()
})

test('finalize stops when a newer publish attempt owns publisher attribution', async () => {
	setupPublish()
	mockModule.recordPackageAppPublisherUnknown.mockResolvedValueOnce(false)

	await expect(
		finalizePublishedEntitySource({
			env: kvEnv,
			source: source() as ReturnType<typeof source> & {
				entity_kind: 'package'
			},
			publishedCommit: 'commit-new',
			files: { 'package.json': '{}' },
			baseUrl: 'https://kody.test',
			publisherUnknown: true,
		}),
	).rejects.toBeInstanceOf(PublishSupersededError)

	expect(mockModule.recordPackageAppPublisherUnknown).toHaveBeenCalledWith(
		expect.objectContaining({
			attempt: { sourceId: 'source-1', attempt: 1 },
		}),
	)
	expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()
	expect(mockModule.refreshSavedPackageProjection).not.toHaveBeenCalled()
	expect(mockModule.writePublishedPublishChecksVersion).not.toHaveBeenCalled()
})

test.each([false, true])(
	'finalize reverts the previous pointer after projection failure when it still owns the pointer (predecessor released: %s)',
	async (released) => {
		setupPublish()
		if (released) {
			mockModule.readEntitySourceById.mockResolvedValueOnce({
				...source(),
				entity_kind: 'package',
				user_id: ownerIdFromStored('user-1'),
				published_commit: 'commit-new',
				serving_commit: 'commit-old',
				held_commit: null,
				assets_manifest_digest: 'held-assets',
			})
		}
		mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
		mockModule.refreshSavedPackageProjection.mockRejectedValueOnce(
			new Error('projection unavailable'),
		)
		mockModule.revertEntitySourcePublishedCommitTo.mockClear()
		mockModule.revertEntitySourcePublishedCommitTo.mockResolvedValueOnce(true)
		mockModule.deletePublishedSourceSnapshot.mockClear()

		await expect(
			finalizePublishedEntitySource({
				env: kvEnv,
				source: {
					...source(),
					entity_kind: 'package',
					serving_commit: 'commit-serving',
					held_commit: 'commit-old',
					assets_manifest_digest: 'served-assets',
					pending_assets_digest: 'held-assets',
				},
				publishedCommit: 'commit-new',
				files: { 'package.json': '{}' },
				baseUrl: 'https://kody.test',
			}),
		).rejects.toThrow('projection unavailable')

		expect(mockModule.revertEntitySourcePublishedCommitTo).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				attempt: 1,
				previousCommit: 'commit-old',
				previousServingCommit: released ? 'commit-old' : 'commit-serving',
				previousHeldCommit: released ? null : 'commit-old',
				previousServedAssetsDigest: released ? 'held-assets' : 'served-assets',
				previousAssetsDigest: 'held-assets',
				manifestPath: 'package.json',
				sourceRoot: '/',
				externalCheckUntil: null,
			}),
		)
		expect(mockModule.deletePublishedSourceSnapshot).not.toHaveBeenCalled()
	},
)

test('attempt 1 projection failure cannot revert attempt 2 publishing the same commit', async () => {
	setupPublish()
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.refreshSavedPackageProjection.mockRejectedValueOnce(
		new Error('projection unavailable'),
	)
	let livePublishedCommit: string | null = 'commit-new'
	let livePublishedAttempt = 2
	mockModule.revertEntitySourcePublishedCommitTo.mockClear()
	mockModule.revertEntitySourcePublishedCommitTo.mockImplementationOnce(
		async (_db, input) => {
			if (livePublishedAttempt !== input.attempt) return false
			livePublishedCommit = input.previousCommit
			return true
		},
	)
	mockModule.deletePublishedSourceSnapshot.mockClear()

	await expect(
		finalizePublishedEntitySource({
			env: kvEnv,
			source: source() as ReturnType<typeof source> & {
				entity_kind: 'package'
			},
			publishedCommit: 'commit-new',
			files: { 'package.json': '{}' },
			baseUrl: 'https://kody.test',
		}),
	).rejects.toThrow('projection unavailable')

	expect(livePublishedCommit).toBe('commit-new')
	expect(livePublishedAttempt).toBe(2)
	expect(mockModule.revertEntitySourcePublishedCommitTo).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			attempt: 1,
			previousCommit: 'commit-old',
		}),
	)
	expect(mockModule.deletePublishedSourceSnapshot).not.toHaveBeenCalled()
})

test('finalize writes the published snapshot before flipping published_commit', async () => {
	const callOrder: Array<string> = []
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.writePublishedSourceSnapshot.mockImplementation(async () => {
		callOrder.push('writePublishedSourceSnapshot')
		return 'snapshot-key'
	})
	mockModule.moveEntitySourcePublishedCommit.mockImplementation(async () => {
		callOrder.push('moveEntitySourcePublishedCommit')
		return true
	})
	mockModule.refreshSavedPackageProjection.mockResolvedValue(undefined)

	await finalizePublishedEntitySource({
		env: kvEnv,
		source: source() as ReturnType<typeof source> & { entity_kind: 'package' },
		publishedCommit: 'commit-new',
		files: { 'package.json': '{}' },
		baseUrl: 'https://kody.test',
	})

	expect(callOrder.slice(0, 2)).toEqual([
		'writePublishedSourceSnapshot',
		'moveEntitySourcePublishedCommit',
	])
	expect(mockModule.moveEntitySourcePublishedCommit).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({ publishedCommit: 'commit-new' }),
	)
})

test('external finalize leaves the prior commit published when closure storage fails and allows a retry', async () => {
	setupPublish()
	mockModule.moveEntitySourcePublishedCommit.mockClear()
	const finalize = () =>
		finalizePublishedEntitySource({
			env: kvEnv,
			source: source() as ReturnType<typeof source> & {
				entity_kind: 'package'
			},
			publishedCommit: 'commit-new',
			files: { 'package.json': JSON.stringify(manifest) },
			baseUrl: 'https://kody.test',
		})
	const retryMessage =
		'Could not store published credential needs. Retry the publish.'
	mockModule.storePublishedCredentialNeeds.mockRejectedValueOnce(
		new Error(retryMessage),
	)
	await expect(finalize()).rejects.toThrow(retryMessage)
	expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()
	await finalize()
	expect(mockModule.moveEntitySourcePublishedCommit).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			expectedCommit: 'commit-old',
			publishedCommit: 'commit-new',
		}),
	)
})

test('finalize forwards actorUserId into listing auto-follow sync', async () => {
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(false)
	mockModule.moveEntitySourcePublishedCommit.mockResolvedValue(true)
	mockModule.refreshSavedPackageProjection.mockResolvedValue(undefined)
	mockModule.syncActiveCommunityListingToPublishedCommit.mockClear()

	await finalizePublishedEntitySource({
		env: kvEnv,
		source: source() as ReturnType<typeof source> & { entity_kind: 'package' },
		publishedCommit: 'commit-new',
		files: { 'package.json': '{}' },
		baseUrl: 'https://kody.test',
		actorUserId: 'actor-approver',
	})

	expect(
		mockModule.syncActiveCommunityListingToPublishedCommit,
	).toHaveBeenCalledWith(
		expect.objectContaining({
			packageId: 'package-1',
			publishedCommit: 'commit-new',
			actorUserId: 'actor-approver',
		}),
	)
})

test('finalize records who published a package before the new code serves', async () => {
	const callOrder: Array<string> = []
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(false)
	mockModule.recordPackageAppPublisher.mockImplementation(async () => {
		callOrder.push('recordPackageAppPublisher')
		return true
	})
	mockModule.recordPackageAppPublisherUnknown.mockImplementation(async () => {
		callOrder.push('recordPackageAppPublisherUnknown')
		return true
	})
	mockModule.moveEntitySourcePublishedCommit.mockImplementation(async () => {
		callOrder.push('moveEntitySourcePublishedCommit')
		return true
	})
	mockModule.refreshSavedPackageProjection.mockResolvedValue(undefined)
	const finalize = (extra: {
		actorUserId?: string
		publisherUnknown?: boolean
	}) =>
		finalizePublishedEntitySource({
			env: kvEnv,
			source: source() as ReturnType<typeof source> & {
				entity_kind: 'package'
			},
			publishedCommit: 'commit-new',
			files: { 'package.json': '{}' },
			baseUrl: 'https://kody.test',
			...extra,
		})

	await finalize({ actorUserId: 'member-1' })
	expect(callOrder).toEqual([
		'recordPackageAppPublisher',
		'moveEntitySourcePublishedCommit',
	])
	expect(mockModule.recordPackageAppPublisher).toHaveBeenLastCalledWith(
		expect.objectContaining({
			personId: 'member-1',
			attempt: { sourceId: 'source-1', attempt: 1 },
		}),
	)

	callOrder.length = 0
	await finalize({ publisherUnknown: true })
	expect(callOrder).toEqual([
		'recordPackageAppPublisherUnknown',
		'moveEntitySourcePublishedCommit',
	])
	expect(mockModule.recordPackageAppPublisherUnknown).toHaveBeenLastCalledWith(
		expect.objectContaining({
			attempt: { sourceId: 'source-1', attempt: 1 },
		}),
	)

	callOrder.length = 0
	await finalize({})
	expect(callOrder).toEqual(['moveEntitySourcePublishedCommit'])

	// The person the profile was built for is recorded, even if the
	// requester noted for the commit changes while the profile reconciles.
	mockModule.resolvePackageAppPublishingPerson.mockClear()
	mockModule.resolvePackageAppPublishingPerson
		.mockResolvedValueOnce('member-3')
		.mockResolvedValueOnce('member-2')
	mockModule.recordPackageAppPublisher.mockClear()
	await finalize({ actorUserId: 'org-1' })
	expect(mockModule.resolvePackageAppPublishingPerson).toHaveBeenCalledTimes(1)
	expect(mockModule.recordPackageAppPublisher).toHaveBeenCalledTimes(1)
	expect(mockModule.recordPackageAppPublisher).toHaveBeenCalledWith(
		expect.objectContaining({ personId: 'member-3' }),
	)

	mockModule.recordPackageAppPublisher.mockRejectedValueOnce(
		new Error('d1 down'),
	)
	callOrder.length = 0
	await expect(finalize({ actorUserId: 'member-1' })).rejects.toThrow('d1 down')
	expect(callOrder).toEqual([])
})

test('finalize leaves published_commit alone when snapshot write fails', async () => {
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.writePublishedSourceSnapshot.mockRejectedValueOnce(
		new Error('kv unavailable'),
	)
	mockModule.moveEntitySourcePublishedCommit.mockClear()

	await expect(
		finalizePublishedEntitySource({
			env: kvEnv,
			source: source() as ReturnType<typeof source> & {
				entity_kind: 'package'
			},
			publishedCommit: 'commit-new',
			files: { 'package.json': '{}' },
			baseUrl: 'https://kody.test',
		}),
	).rejects.toThrow('kv unavailable')

	expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()
	expect(mockModule.deletePublishedSourceSnapshot).not.toHaveBeenCalled()
})

test('a failed pointer move keeps the snapshot staged by a same-commit retry', async () => {
	setupPublish()
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.writePublishedSourceSnapshot.mockClear()
	mockModule.deletePublishedSourceSnapshot.mockClear()
	mockModule.claimEntitySourcePublishAttempt
		.mockResolvedValueOnce(1)
		.mockResolvedValueOnce(2)
	const firstMoving = Promise.withResolvers<void>()
	const firstMove = Promise.withResolvers<boolean>()
	const retryMove = Promise.withResolvers<boolean>()
	mockModule.moveEntitySourcePublishedCommit
		.mockImplementationOnce(() => {
			firstMoving.resolve()
			return firstMove.promise
		})
		.mockImplementationOnce(() => {
			// Both snapshots are written. The old pointer remains live until
			// the retry moves it, so a cleanup based on a fresh read is unsafe.
			firstMove.reject(new Error('d1 unavailable'))
			return retryMove.promise
		})
	const finalize = () =>
		finalizePublishedEntitySource({
			env: kvEnv,
			source: source() as ReturnType<typeof source> & {
				entity_kind: 'package'
			},
			publishedCommit: 'commit-new',
			files: { 'package.json': '{}' },
			baseUrl: 'https://kody.test',
		})
	const first = finalize()
	await firstMoving.promise
	const retry = finalize()
	await expect(first).rejects.toThrow('d1 unavailable')
	retryMove.resolve(true)
	await retry

	expect(mockModule.writePublishedSourceSnapshot).toHaveBeenCalledTimes(2)
	expect(mockModule.deletePublishedSourceSnapshot).not.toHaveBeenCalled()
})

test('external publish runs beforeFinalize after checks and before moving the published pointer', async () => {
	setupPublish()
	const order: Array<string> = []
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.runRepoChecks.mockImplementation(async () => {
		order.push('checks')
		return passingChecks
	})
	mockModule.moveEntitySourcePublishedCommit.mockImplementation(async () => {
		order.push('published-pointer')
		return true
	})

	const result = await publish({
		beforeFinalize: async () => {
			order.push('before-finalize')
		},
	})

	expect(result.status).toBe('published')
	expect(order.indexOf('checks')).toBeGreaterThanOrEqual(0)
	expect(order.indexOf('before-finalize')).toBeGreaterThan(
		order.indexOf('checks'),
	)
	expect(order.indexOf('published-pointer')).toBeGreaterThan(
		order.indexOf('before-finalize'),
	)
})

test('finalize keeps the snapshot when a concurrent pointer flip already landed', async () => {
	setupPublish({ published_commit: 'commit-new' })
	mockModule.hasPublishedRuntimeArtifacts.mockReturnValue(true)
	mockModule.writePublishedSourceSnapshot.mockResolvedValue('snapshot-key')
	mockModule.moveEntitySourcePublishedCommit.mockRejectedValueOnce(
		new Error('d1 unavailable'),
	)
	mockModule.deletePublishedSourceSnapshot.mockClear()

	await expect(
		finalizePublishedEntitySource({
			env: kvEnv,
			source: source() as ReturnType<typeof source> & {
				entity_kind: 'package'
			},
			publishedCommit: 'commit-new',
			files: { 'package.json': '{}' },
			baseUrl: 'https://kody.test',
		}),
	).rejects.toThrow('d1 unavailable')

	expect(mockModule.deletePublishedSourceSnapshot).not.toHaveBeenCalled()
})

test('protected package finishes checks then withholds published_commit unless merging the request', async () => {
	setupPublish()
	mockModule.runRepoChecks.mockResolvedValue(passingChecks)
	mockModule.loadLockedSavedPackage.mockResolvedValue({
		id: 'package-1',
		userId: ownerIdFromStored('user-1'),
		name: '@scope/demo',
		kodyId: 'demo',
		description: 'Demo',
		tags: [],
		searchText: null,
		sourceId: 'source-1',
		hasApp: false,
		hasSkills: false,
		hidden: false,
		isPrivate: false,
		isInternetVisible: false,
		lockedAt: '2026-08-28T12:00:00.000Z',
		createdAt: '2026-05-04T00:00:00.000Z',
		updatedAt: '2026-05-04T00:00:00.000Z',
	})

	await expect(
		publish({ deferBundleCheckToRebuild: true }),
	).resolves.toMatchObject({
		status: 'protected',
		previous_commit: 'commit-old',
		pending_commit: 'commit-new',
		packageId: 'package-1',
		packageName: '@scope/demo',
	})
	expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()
	expect(mockModule.refreshSavedPackageProjection).not.toHaveBeenCalled()
	expect(
		mockModule.runRepoChecks.mock.calls[0]?.[0]?.deferBundleCheckToRebuild,
	).toBeUndefined()

	mockModule.runRepoChecks.mockClear()
	const published = await publish({
		protectedMainMerge: true,
		deferBundleCheckToRebuild: true,
	})
	expect(mockModule.runRepoChecks).toHaveBeenCalledWith(
		expect.objectContaining({ deferBundleCheckToRebuild: true }),
	)
	expect(published.status).toBe('published')
	expect(mockModule.moveEntitySourcePublishedCommit).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({ id: 'source-1', publishedCommit: 'commit-new' }),
	)
})

test('changed credential needs pause the publish unless the owner approved them', async () => {
	setupPublish({
		assets_manifest_digest: 'assets-old',
		serving_commit: 'commit-old',
	})
	mockModule.runRepoChecks.mockResolvedValue({
		...passingChecks,
		manifest: assetAppManifest,
	})
	const approval = {
		requestId: 'request-1',
		packageId: 'package-1',
		packageName: '@scope/demo',
		kodyId: 'demo',
		pendingCommit: 'commit-new',
		changes: [
			{
				key: 'MAIL',
				change: 'added' as const,
				after: { kind: 'secret' as const, provider: 'resend', multiple: false },
			},
		],
		message: 'needs changed',
	}
	mockModule.requireCredentialNeedsApproval.mockResolvedValue(approval)

	await expect(publish({ reconciledPush: true })).resolves.toEqual({
		status: 'approval_required',
		previous_commit: 'commit-old',
		pending_commit: 'commit-new',
		message: 'needs changed',
		approval,
	})
	expect(mockModule.requireCredentialNeedsApproval).toHaveBeenCalledWith(
		expect.objectContaining({
			pendingCommit: 'commit-new',
			files: { 'package.json': '{}' },
			pausedExternalPublish: {
				allowForce: false,
				destructiveOverwriteConfirmed: false,
				reconciledPush: true,
			},
		}),
	)
	expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()
	expect(mockModule.refreshSavedPackageProjection).not.toHaveBeenCalled()

	mockModule.requireCredentialNeedsApproval.mockClear()
	const approved = await publish({
		credentialNeedsApproved: true,
		reconciledPush: true,
	})
	expect(approved.status).toBe('published')
	expect(mockModule.requireCredentialNeedsApproval).not.toHaveBeenCalled()
	expect(mockModule.moveEntitySourcePublishedCommit).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({ assetsDigest: '' }),
	)
})

test('preview publish refuses changed credential needs without queuing approval or advancing main', async () => {
	setupPublish()
	mockModule.runRepoChecks.mockResolvedValue(passingChecks)
	const beforeFinalize = vi.fn(async () => {})
	mockModule.diffCredentialNeedsForPublish.mockResolvedValueOnce([
		{
			key: 'MAIL',
			change: 'added',
			after: { kind: 'secret', provider: 'resend', multiple: false },
		},
	])
	await expect(
		publish({ refuseCredentialNeedsApproval: true, beforeFinalize }),
	).rejects.toThrow('Use the normal publish workflow')
	expect(mockModule.requireCredentialNeedsApproval).not.toHaveBeenCalled()
	expect(beforeFinalize).not.toHaveBeenCalled()
	expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()

	await expect(
		publish({ refuseCredentialNeedsApproval: true, beforeFinalize }),
	).resolves.toMatchObject({ status: 'published' })
	expect(beforeFinalize).toHaveBeenCalledOnce()
	expect(mockModule.requireCredentialNeedsApproval).not.toHaveBeenCalled()
})

test('locked package with failing checks answers checks_failed, never locked or approval_required', async () => {
	setupPublish()
	const stampFailure = {
		kind: 'credentials',
		ok: false,
		message:
			'Credential stamp publish gate (issue #3836 phase 1):\nPublish failed. src/index.ts uses |scope=',
	}
	mockModule.runRepoChecks.mockResolvedValue({
		ok: false,
		results: [{ kind: 'manifest', ok: true, message: 'ok' }, stampFailure],
		manifest,
		sourceFiles: {},
	})
	mockModule.loadLockedSavedPackage.mockResolvedValue({
		id: 'package-1',
		userId: ownerIdFromStored('user-1'),
		name: '@scope/demo',
		kodyId: 'demo',
		description: 'Demo',
		tags: [],
		searchText: null,
		sourceId: 'source-1',
		hasApp: false,
		hasSkills: false,
		hidden: false,
		isPrivate: false,
		isInternetVisible: false,
		lockedAt: '2026-08-28T12:00:00.000Z',
		createdAt: '2026-05-04T00:00:00.000Z',
		updatedAt: '2026-05-04T00:00:00.000Z',
	})

	const result = await publish()
	// The approval link comes from the locked / approval_required answers.
	// A commit that fails checks must never reach either.
	expect(result).toMatchObject({
		status: 'checks_failed',
		failed_checks: [stampFailure],
	})
	expect(mockModule.requireCredentialNeedsApproval).not.toHaveBeenCalled()
	expect(mockModule.moveEntitySourcePublishedCommit).not.toHaveBeenCalled()
})
