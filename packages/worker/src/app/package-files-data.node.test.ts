import { channel } from 'node:diagnostics_channel'
import { runWithRequestContext } from '#worker/request-context.ts'
import { startFileRequest } from '#worker/usage/file-request-trace.ts'
import { workloadChannelName } from '#worker/usage/workload-trace.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import type * as authenticatedUser from '#app/authenticated-user.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import type * as highlightCode from '#app/highlight-code.ts'
import type * as packagePage from '#app/package-page.ts'
import type { PackagePageAccess } from '#app/package-page.ts'
import type * as profileRepo from '#worker/community/profile-repo.ts'
import type { UserSocialRow } from '#worker/community/profile-repo.ts'
import type * as communityRepo from '#worker/community/repo.ts'
import type {
	CommunityListingRecord,
	ProfileVisibility,
} from '#worker/community/types.ts'
import type * as publishedRuntimeArtifacts from '#worker/package-runtime/published-runtime-artifacts.ts'
import type { PublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import type * as packageRegistryRepo from '#worker/package-registry/repo.ts'
import type * as packageSource from '#worker/package-registry/source.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import type * as artifactFile from '#worker/repo/artifact-file.ts'
import type * as artifactHeadCache from '#worker/repo/artifact-head-cache.ts'
import type * as artifactSourceSnapshot from '#worker/repo/artifact-source-snapshot.ts'
import type * as artifacts from '#worker/repo/artifacts.ts'
import type * as entitySources from '#worker/repo/entity-sources.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import type { AccountPackageDetail } from '#universal/loader-data.ts'
import { sessionRequestContext } from '#worker/test-support/request-context.ts'
import { maxPackageFilePreviewBytes } from '#universal/package-file-media.ts'

const mockModule = vi.hoisted(() => ({
	getCommunityListingById:
		vi.fn<typeof communityRepo.getCommunityListingById>(),
	getEntitySourceById: vi.fn<typeof entitySources.getEntitySourceById>(),
	getEntitySourceByEntity:
		vi.fn<typeof entitySources.getEntitySourceByEntity>(),
	resolveArtifactSourceHead:
		vi.fn<typeof artifactHeadCache.resolveCachedArtifactSourceHead>(),
	resolveArtifactSourceNamedRef:
		vi.fn<typeof artifacts.resolveArtifactSourceNamedRef>(),
	readPublishedSourceSnapshot:
		vi.fn<typeof publishedRuntimeArtifacts.readPublishedSourceSnapshot>(),
	readArtifactSourceSnapshot:
		vi.fn<typeof artifactSourceSnapshot.readArtifactSourceSnapshot>(),
	readAuthenticatedAppUser:
		vi.fn<typeof authenticatedUser.readAuthenticatedAppUser>(),
	loadPackagePage: vi.fn<typeof packagePage.loadPackagePage>(),
	loadPackageSourceBySourceId:
		vi.fn<typeof packageSource.loadPackageSourceBySourceId>(),
	highlightMarkdownFences: vi.fn<typeof highlightCode.highlightMarkdownFences>(
		async () => [],
	),
	highlightSnippets: vi.fn<typeof highlightCode.highlightSnippets>(
		async () => [],
	),
	readArtifactFileAtCommit:
		vi.fn<typeof artifactFile.readArtifactFileAtCommit>(),
	readArtifactTreeAtCommit:
		vi.fn<typeof artifactFile.readArtifactTreeAtCommit>(),
	readNativeArtifactFilesViewAtCommit: vi.fn<
		typeof artifactFile.readNativeArtifactFilesViewAtCommit
	>(async () => ({ kind: 'unavailable' as const })),
	readNativeArtifactRawFileAtCommit: vi.fn<
		typeof artifactFile.readNativeArtifactRawFileAtCommit
	>(async () => ({ kind: 'unavailable' as const })),
	readNativeArtifactRootReadmeAtCommit: vi.fn<
		typeof artifactFile.readNativeArtifactRootReadmeAtCommit
	>(async () => ({ kind: 'unavailable' as const })),
	getUserSocialRowByUsername:
		vi.fn<typeof profileRepo.getUserSocialRowByUsername>(),
	getSavedPackageById: vi.fn<typeof packageRegistryRepo.getSavedPackageById>(),
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: (
		...args: Parameters<typeof packageRegistryRepo.getSavedPackageById>
	) => mockModule.getSavedPackageById(...args),
}))

vi.mock('#worker/community/repo.ts', () => ({
	getCommunityListingById: (
		...args: Parameters<typeof communityRepo.getCommunityListingById>
	) => mockModule.getCommunityListingById(...args),
}))

vi.mock('#worker/community/profile-repo.ts', () => ({
	getUserSocialRowByUsername: (
		...args: Parameters<typeof profileRepo.getUserSocialRowByUsername>
	) => mockModule.getUserSocialRowByUsername(...args),
}))

vi.mock('#worker/repo/entity-sources.ts', () => ({
	getEntitySourceById: (
		...args: Parameters<typeof entitySources.getEntitySourceById>
	) => mockModule.getEntitySourceById(...args),
	getEntitySourceByEntity: (
		...args: Parameters<typeof entitySources.getEntitySourceByEntity>
	) => mockModule.getEntitySourceByEntity(...args),
}))

vi.mock('#worker/repo/artifact-head-cache.ts', () => ({
	resolveCachedArtifactSourceHead: (
		...args: Parameters<
			typeof artifactHeadCache.resolveCachedArtifactSourceHead
		>
	) => mockModule.resolveArtifactSourceHead(...args),
}))

vi.mock('#worker/repo/artifacts.ts', async (importOriginal) => ({
	...(await importOriginal<typeof artifacts>()),
	resolveArtifactSourceNamedRef: mockModule.resolveArtifactSourceNamedRef,
}))

vi.mock('#worker/repo/artifact-source-snapshot.ts', () => ({
	readArtifactSourceSnapshot: (
		...args: Parameters<
			typeof artifactSourceSnapshot.readArtifactSourceSnapshot
		>
	) => mockModule.readArtifactSourceSnapshot(...args),
}))

vi.mock('#worker/package-runtime/published-runtime-artifacts.ts', () => ({
	readPublishedSourceSnapshot: (
		...args: Parameters<
			typeof publishedRuntimeArtifacts.readPublishedSourceSnapshot
		>
	) => mockModule.readPublishedSourceSnapshot(...args),
}))

vi.mock('#app/authenticated-user.ts', () => ({
	readAuthenticatedAppUser: (
		...args: Parameters<typeof authenticatedUser.readAuthenticatedAppUser>
	) => mockModule.readAuthenticatedAppUser(...args),
}))

vi.mock('#app/package-page.ts', () => ({
	loadPackagePage: (...args: Parameters<typeof packagePage.loadPackagePage>) =>
		mockModule.loadPackagePage(...args),
}))

vi.mock('#worker/package-registry/source.ts', () => ({
	loadPackageSourceBySourceId: (
		...args: Parameters<typeof packageSource.loadPackageSourceBySourceId>
	) => mockModule.loadPackageSourceBySourceId(...args),
}))

vi.mock('#app/highlight-code.ts', () => ({
	highlightMarkdownFences: (
		...args: Parameters<typeof highlightCode.highlightMarkdownFences>
	) => mockModule.highlightMarkdownFences(...args),
	highlightSnippets: (
		...args: Parameters<typeof highlightCode.highlightSnippets>
	) => mockModule.highlightSnippets(...args),
}))

vi.mock('#worker/repo/artifact-file.ts', () => ({
	readArtifactFileAtCommit: (
		...args: Parameters<typeof artifactFile.readArtifactFileAtCommit>
	) => mockModule.readArtifactFileAtCommit(...args),
	readArtifactTreeAtCommit: (
		...args: Parameters<typeof artifactFile.readArtifactTreeAtCommit>
	) => mockModule.readArtifactTreeAtCommit(...args),
	readNativeArtifactFilesViewAtCommit: (
		...args: Parameters<typeof artifactFile.readNativeArtifactFilesViewAtCommit>
	) => mockModule.readNativeArtifactFilesViewAtCommit(...args),
	readNativeArtifactRawFileAtCommit: (
		...args: Parameters<typeof artifactFile.readNativeArtifactRawFileAtCommit>
	) => mockModule.readNativeArtifactRawFileAtCommit(...args),
	readNativeArtifactRootReadmeAtCommit: (
		...args: Parameters<
			typeof artifactFile.readNativeArtifactRootReadmeAtCommit
		>
	) => mockModule.readNativeArtifactRootReadmeAtCommit(...args),
}))

const {
	loadAccessiblePackageFileRaw,
	loadAccessiblePackageFilesData,
	loadCommunityPackageFileRaw,
	loadCommunityPackageFilesData,
	loadOwnerPackageReadme,
	loadPlainRepoFilesData,
	resolvePackagePageReadmeImageBaseHref,
} = await import('./package-files-data.ts')

const env = { APP_DB: {}, BUNDLE_ARTIFACTS_KV: {} } as Env
const listing: CommunityListingRecord = {
	id: 'listing-1',
	ownerUserId: ownerIdFromStored('owner-1'),
	packageId: 'pkg-1',
	sourceId: 'src-1',
	kodyId: 'sentry',
	name: '@kentcdodds/sentry',
	description: 'Sentry package',
	tags: [],
	category: 'other',
	searchText: null,
	readmeContent: null,
	license: 'MIT',
	pinnedCommit: 'abc123',
	iconCommit: 'abc123',
	status: 'active',
	trustedCommit: null,
	trustedAt: null,
	trusted: false,
	featuredAt: null,
	featured: false,
	createdAt: '2026-01-01T00:00:00.000Z',
	updatedAt: '2026-01-01T00:00:00.000Z',
	publishedAt: '2026-01-01T00:00:00.000Z',
}

function ownerSocialRow(profileVisibility: ProfileVisibility): UserSocialRow {
	return {
		id: 1,
		username: 'kentcdodds',
		email: 'owner@example.com',
		stable_user_id: 'owner-1',
		personal_org_id: null,
		display_name: null,
		bio: null,
		avatar_key: null,
		profile_visibility: profileVisibility,
		created_at: '2026-01-01T00:00:00.000Z',
	}
}

const entitySource: EntitySourceRow = {
	id: 'src-1',
	user_id: ownerIdFromStored('owner-1'),
	entity_kind: 'package',
	entity_id: 'pkg-1',
	repo_id: 'repo-1',
	published_commit: 'abc123',
	indexed_commit: null,
	manifest_path: 'package.json',
	source_root: '/',
	last_external_check_at: null,
	external_check_until: null,
	created_at: '2026-01-01T00:00:00.000Z',
	updated_at: '2026-01-01T00:00:00.000Z',
}

function publishedSnapshot(
	files: Record<string, string>,
): PublishedSourceSnapshot {
	return {
		version: 1,
		sourceId: 'src-1',
		repoId: 'repo-1',
		entityKind: 'package',
		entityId: 'pkg-1',
		publishedCommit: 'abc123',
		manifestPath: 'package.json',
		sourceRoot: '/',
		files,
		createdAt: '2026-01-01T00:00:00.000Z',
	}
}

function viewer(userId: string): AuthenticatedAppUser {
	return {
		sessionUserId: '42',
		userId: 42,
		username: 'viewer',
		email: 'viewer@example.com',
		emailVerified: true,
		emailVerificationDelivery: null,
		displayName: 'viewer',
		roles: [],
		permissions: [],
		artifactOwnerIds: [],
		mcpUser: {
			userId: personIdFromStored(userId),
			email: 'viewer@example.com',
			username: 'viewer',
			displayName: 'viewer',
		},
		request: sessionRequestContext(userId),
	}
}

const pngBytes = Uint8Array.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1,
])
const png = String.fromCharCode(...pngBytes)

function publishListing({
	files = { 'README.md': '# Sentry\n' } as Record<string, string> | null,
	headCommit = 'abc123',
	viewerUserId = null as string | null,
	profileVisibility = 'public' as ProfileVisibility,
} = {}) {
	mockModule.getCommunityListingById.mockResolvedValue(listing)
	mockModule.getUserSocialRowByUsername.mockResolvedValue(
		ownerSocialRow(profileVisibility),
	)
	mockModule.getEntitySourceById.mockResolvedValue(entitySource)
	mockModule.resolveArtifactSourceHead.mockResolvedValue({
		branch: 'main',
		commit: headCommit,
	})
	mockModule.readPublishedSourceSnapshot.mockResolvedValue(
		files && publishedSnapshot(files),
	)
	mockModule.readArtifactSourceSnapshot.mockResolvedValue(null)
	mockModule.readAuthenticatedAppUser.mockResolvedValue(
		viewerUserId ? viewer(viewerUserId) : null,
	)
}

const plainRepoEntitySource: EntitySourceRow = {
	id: 'src-plain-1',
	user_id: ownerIdFromStored('owner-1'),
	entity_kind: 'repo',
	entity_id: 'user-repo-1',
	repo_id: 'artifacts-repo-1',
	published_commit: null,
	indexed_commit: 'idxabc1',
	manifest_path: '',
	source_root: '/',
	last_external_check_at: null,
	external_check_until: null,
	created_at: '2026-01-01T00:00:00.000Z',
	updated_at: '2026-01-01T00:00:00.000Z',
}

function plainRepoOwnerPackage(
	overrides: Partial<AccountPackageDetail> = {},
): AccountPackageDetail {
	return {
		id: 'user-repo-1',
		name: '@kentcdodds/notes',
		kodyId: 'notes',
		description: 'Plain notes repo',
		tags: [],
		hasApp: false,
		sourceId: 'src-plain-1',
		lockedAt: null,
		codemodsOptedOutAt: null,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		hidden: false,
		isPrivate: false,
		isInternetVisible: false,
		redirectPageToApp: false,
		hasCommunityListing: false,
		listingNeedsRepublish: false,
		listingAhead: null,
		forkAhead: null,
		searchText: null,
		exports: null,
		publishedCommit: 'idxabc1',
		pendingCommit: 'idxabc1',
		pendingCommitKnown: true,
		publishedVersion: null,
		unpublishedChangeCount: null,
		ownerIsPersonal: true,
		communityFork: null,
		...overrides,
	}
}

function plainRepoPage(
	overrides: Partial<Extract<PackagePageAccess, { kind: 'page' }>> = {},
): Extract<PackagePageAccess, { kind: 'page' }> {
	return {
		kind: 'page',
		username: 'kentcdodds',
		kodyId: 'notes',
		listing: null,
		ownerPackage: plainRepoOwnerPackage(),
		hasPackage: false,
		viewerIsOwner: false,
		viewerCanManage: false,
		viewerCanManageAccess: false,
		viewerCanSeeConnectedPeople: false,
		viewerCanPublish: false,
		viewerCanDelete: false,
		viewerCanAdoptCommunityFork: false,
		loggedIn: false,
		invocationUrlOrigin: 'https://example.com',
		ownerUserId: ownerIdFromStored('owner-1'),
		ownerProfilePublic: true,
		followTarget: null,
		...overrides,
	}
}

function publishPlainRepo({
	files = {
		'README.md': '# Notes\n',
		'docs/guide.md': 'Guide\n',
	} as Record<string, string>,
	headCommit = 'headlive1',
	viewerIsOwner = false,
	isPrivate = false,
} = {}) {
	mockModule.loadPackagePage.mockResolvedValue(
		plainRepoPage({
			viewerIsOwner,
			loggedIn: viewerIsOwner,
			ownerPackage: plainRepoOwnerPackage({ isPrivate }),
		}),
	)
	mockModule.getEntitySourceById.mockResolvedValue(plainRepoEntitySource)
	mockModule.getEntitySourceByEntity.mockResolvedValue(plainRepoEntitySource)
	mockModule.resolveArtifactSourceHead.mockResolvedValue({
		branch: 'main',
		commit: headCommit,
	})
	mockModule.readPublishedSourceSnapshot.mockResolvedValue(null)
	mockModule.readArtifactSourceSnapshot.mockResolvedValue({
		published_commit: headCommit,
		files,
	})
	mockModule.readAuthenticatedAppUser.mockResolvedValue(
		viewerIsOwner ? viewer('owner-1') : null,
	)
}

function loadTree(selectedPath = '', ref = 'main') {
	return loadCommunityPackageFilesData({
		env,
		request: new Request(
			`https://example.com/@kentcdodds/sentry/tree/${ref}/${selectedPath}`,
		),
		listingId: 'listing-1',
		selectedPath,
		ref,
	})
}

function loadRaw(selectedPath: string, ref = 'main') {
	return loadCommunityPackageFileRaw({
		env,
		request: new Request(
			`https://example.com/@kentcdodds/sentry/raw/${ref}/${selectedPath}`,
		),
		listingId: 'listing-1',
		selectedPath,
		ref,
	})
}

test('listed package tree chrome marks the owner, links only a public owner profile, and serves README images only at the pin', async () => {
	publishListing({ viewerUserId: 'owner-1' })
	expect(await loadTree()).toMatchObject({
		ok: true,
		username: 'kentcdodds',
		kodyId: 'sentry',
		viewerIsOwner: true,
		isPrivate: false,
		backHref: '/@kentcdodds/sentry',
		filesBasePath: '/@kentcdodds/sentry/tree/main',
		imageBaseHref: '/@kentcdodds/sentry/assets',
		iconUrl: '/community/listing-1/icon/abc123',
		description: 'Sentry package',
		ownerProfilePublic: true,
	})

	publishListing({ profileVisibility: 'private' })
	expect(await loadTree()).toMatchObject({
		ok: true,
		viewerIsOwner: false,
		username: 'kentcdodds',
		kodyId: 'sentry',
		description: 'Sentry package',
		ownerProfilePublic: false,
	})

	publishListing({
		headCommit: 'deadbeef',
		files: { 'README.md': '![poster](./docs/poster.png)\n' },
	})
	mockModule.getEntitySourceById.mockResolvedValue({
		...entitySource,
		published_commit: 'feedface',
	})
	expect(await loadTree()).toMatchObject({
		ok: true,
		viewedCommit: 'abc123',
		imageBaseHref: '/@kentcdodds/sentry/assets',
	})
	expect(await loadRaw('README.md')).toMatchObject({ kind: 'ok' })
	expect(mockModule.readArtifactFileAtCommit).toHaveBeenLastCalledWith(
		expect.objectContaining({ commit: 'abc123' }),
	)
})

test('package page README images opt in for listing README and only matching owner commits', () => {
	const cases = [
		{
			usedListingReadme: true,
			publishedCommit: 'published-ahead',
			expected: '/@kentcdodds/sentry/assets',
		},
		{
			usedListingReadme: false,
			publishedCommit: 'published-ahead',
			expected: null,
		},
		{
			usedListingReadme: false,
			publishedCommit: 'abc123',
			expected: '/@kentcdodds/sentry/assets',
		},
		{
			usedListingReadme: false,
			publishedCommit: 'idxabc1',
			readmeCommit: 'headlive1',
			expected: null,
		},
		{
			usedListingReadme: false,
			publishedCommit: 'abc123',
			readmeCommit: 'abc123',
			expected: '/@kentcdodds/sentry/assets',
		},
	]
	for (const { expected, ...input } of cases) {
		const href = resolvePackagePageReadmeImageBaseHref({
			listingId: 'listing-1',
			ownerUsername: 'kentcdodds',
			kodyId: 'sentry',
			pinnedCommit: 'abc123',
			...input,
		})
		expect({ ...input, href }).toEqual({ ...input, href: expected })
	}
	expect(
		resolvePackagePageReadmeImageBaseHref({
			ownerUsername: 'kentcdodds',
			kodyId: 'notes',
			usedListingReadme: false,
			readmeCommit: 'headlive1',
		}),
	).toBeNull()
})

test('community raw 404s a hex that only has the listing pin snapshot', async () => {
	const missingHex = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'
	publishListing({ files: null })
	mockModule.readPublishedSourceSnapshot.mockImplementation(async (input) =>
		input.publishedCommit === 'abc123'
			? publishedSnapshot({ 'logo.png': png })
			: null,
	)
	mockModule.readArtifactFileAtCommit.mockResolvedValue(null)

	mockModule.readArtifactTreeAtCommit.mockResolvedValue({ 'logo.png': png })
	expect(await loadTree('logo.png', missingHex)).toBeNull()
	expect(await loadRaw('logo.png', missingHex)).toEqual({ kind: 'not-found' })
	expect(mockModule.readArtifactTreeAtCommit).not.toHaveBeenCalled()
	const pinRaw = await loadRaw('logo.png', 'abc123')
	expect(pinRaw).toMatchObject({
		kind: 'ok',
		contentType: 'image/png',
		disposition: 'inline',
		filename: 'logo.png',
		isPrivate: false,
	})
	expect(pinRaw.kind === 'ok' && [...pinRaw.bytes]).toEqual([...pngBytes])
})

test('community files and raw return not found for an unknown branch', async () => {
	publishListing({})
	expect(await loadTree('README.md', 'missing-branch')).toBeNull()
	expect(await loadRaw('README.md', 'missing-branch')).toEqual({
		kind: 'not-found',
	})
})

test('community files and raw still read the listing pin on the default route when HEAD fails', async () => {
	publishListing()
	mockModule.resolveArtifactSourceHead.mockRejectedValue(
		new Error('HEAD unavailable'),
	)
	mockModule.resolveArtifactSourceNamedRef.mockResolvedValue(null)
	mockModule.readArtifactFileAtCommit.mockResolvedValue(null)
	expect(await loadTree('README.md')).toMatchObject({ viewedCommit: 'abc123' })
	expect(await loadRaw('README.md')).toMatchObject({ kind: 'ok' })
})

test.each(['available', 'unavailable'])(
	'community files and raw never use a named-ref lookup with HEAD %s',
	async (head) => {
		publishListing()
		if (head === 'unavailable') {
			mockModule.resolveArtifactSourceHead.mockRejectedValue(
				new Error('HEAD unavailable'),
			)
		}
		mockModule.resolveArtifactSourceNamedRef.mockResolvedValue('release-commit')
		expect(await loadTree('README.md', 'release')).toBeNull()
		expect(await loadRaw('README.md', 'release')).toEqual({ kind: 'not-found' })
		expect(mockModule.resolveArtifactSourceNamedRef).not.toHaveBeenCalled()
	},
)

test.each([
	['available', 'snapshot'],
	['unavailable', 'snapshot'],
	['available', 'Git'],
])(
	'a package reader can resolve a listed repo’s named ref with HEAD %s from %s',
	async (head, backing) => {
		publishListing()
		mockModule.loadPackagePage.mockResolvedValue(
			plainRepoPage({
				kodyId: 'sentry',
				hasPackage: true,
				loggedIn: true,
				viewerIsOwner: true,
				listing: {
					ok: true,
					listing: {
						id: listing.id,
						description: listing.description,
					} as NonNullable<
						NonNullable<ReturnType<typeof plainRepoPage>['listing']>['listing']
					>,
					ownerProfilePublic: true,
					viewerIsOwner: true,
					viewerCanManage: false,
					loggedIn: true,
					viewerIsAdmin: false,
					forkPrompt: '',
					viewerInstall: null,
					ownerPackage: null,
					username: 'kentcdodds',
					invocationUrlOrigin: 'https://example.com',
				},
			}),
		)
		if (head === 'unavailable') {
			mockModule.resolveArtifactSourceHead.mockRejectedValue(
				new Error('HEAD unavailable'),
			)
		}
		mockModule.resolveArtifactSourceNamedRef.mockImplementation(
			async (_env, _repoId, name) =>
				name === 'release' ? 'release-commit' : null,
		)
		mockModule.readPublishedSourceSnapshot.mockImplementation(
			async ({ publishedCommit }) =>
				publishedCommit === 'abc123'
					? publishedSnapshot({ 'README.md': 'Published' })
					: null,
		)
		mockModule.readArtifactSourceSnapshot.mockImplementation(
			async ({ commit }) =>
				backing === 'snapshot' && commit === 'release-commit'
					? { published_commit: commit, files: { 'README.md': 'Release' } }
					: null,
		)
		if (backing === 'Git') {
			mockModule.readArtifactTreeAtCommit.mockImplementation(
				async ({ commit }) =>
					commit === 'release-commit' ? { 'README.md': 'Release' } : null,
			)
		}
		const target = {
			env,
			request: new Request('https://example.com/@kentcdodds/sentry'),
			username: 'kentcdodds',
			kodyId: 'sentry',
			selectedPath: 'README.md',
			includeRepoActions: false,
		}
		expect(
			await loadAccessiblePackageFilesData({ ...target, ref: 'release' }),
		).toMatchObject({ viewedCommit: 'release-commit', content: 'Release' })
		const sha = 'c'.repeat(40)
		mockModule.readArtifactTreeAtCommit.mockImplementation(
			async ({ commit }) =>
				commit === sha || commit === 'release-commit'
					? { 'README.md': commit }
					: null,
		)
		expect(
			await loadAccessiblePackageFilesData({ ...target, ref: sha }),
		).toMatchObject({ viewedCommit: sha, content: sha })
		expect(
			await loadAccessiblePackageFileRaw({ ...target, ref: sha }),
		).toMatchObject({ kind: 'ok', isPrivate: true })
		expect(
			await loadAccessiblePackageFileRaw({ ...target, ref: 'release' }),
		).toMatchObject({ kind: 'ok', isPrivate: true })
		expect(
			await loadAccessiblePackageFilesData({
				...target,
				ref: 'missing-branch',
			}),
		).toBeNull()
		expect(
			await loadAccessiblePackageFileRaw({ ...target, ref: 'missing-branch' }),
		).toEqual({ kind: 'not-found' })
	},
)

test.each(['available', 'unavailable'])(
	'a repo owner can resolve an advertised release branch with HEAD %s, but not missing refs',
	async (head) => {
		publishPlainRepo({ viewerIsOwner: true })
		if (head === 'unavailable') {
			mockModule.resolveArtifactSourceHead.mockRejectedValue(
				new Error('HEAD unavailable'),
			)
		}
		mockModule.resolveArtifactSourceNamedRef.mockImplementation(
			async (_env, _repoId, name) =>
				name === 'release' ? 'release-commit' : null,
		)
		mockModule.readArtifactSourceSnapshot.mockImplementation(
			async ({ commit }) =>
				commit === 'release-commit'
					? { published_commit: commit, files: { 'README.md': 'Release' } }
					: null,
		)

		const target = {
			env,
			request: new Request('https://example.com/@kentcdodds/notes'),
			username: 'kentcdodds',
			kodyId: 'notes',
			selectedPath: 'README.md',
		}
		expect(
			await loadAccessiblePackageFilesData({ ...target, ref: 'release' }),
		).toMatchObject({ viewedCommit: 'release-commit' })
		expect(
			await loadAccessiblePackageFileRaw({ ...target, ref: 'release' }),
		).toMatchObject({ kind: 'ok' })
		expect(
			await loadAccessiblePackageFilesData({
				...target,
				ref: 'missing-branch',
			}),
		).toBeNull()
		expect(
			await loadAccessiblePackageFileRaw({ ...target, ref: 'missing-branch' }),
		).toEqual({ kind: 'not-found' })
	},
)

test.each(['release', 'b'.repeat(40)])(
	'account package files and raw downloads read %s at its own Git commit on snapshot miss',
	async (ref) => {
		const target = ref === 'release' ? 'release-commit' : ref
		publishPrivateSkillsPackage()
		mockModule.resolveArtifactSourceNamedRef.mockResolvedValue('release-commit')
		mockModule.readPublishedSourceSnapshot.mockResolvedValue(null)
		mockModule.readArtifactTreeAtCommit.mockImplementation(
			async ({ commit }) =>
				commit === target ? { 'src/skill-get.ts': 'release' } : null,
		)
		const raw = await loadSkillGetRaw({ ref })
		expect(raw).toMatchObject({
			kind: 'ok',
			bytes: new TextEncoder().encode('release'),
			isPrivate: true,
		})
		await expect(
			loadAccessiblePackageFilesData({
				env,
				request: new Request(
					'https://example.com/@kentcdodds/skills/tree/' + ref,
				),
				username: 'kentcdodds',
				kodyId: 'skills',
				selectedPath: 'src/skill-get.ts',
				ref,
			}),
		).resolves.toMatchObject({
			viewedCommit: target,
			content: 'release',
		})
		expect(mockModule.loadPackageSourceBySourceId).not.toHaveBeenCalled()
	},
)

test.each(['missing-branch', 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'])(
	'plain repo files return not found at the root for missing ref %s',
	async (ref) => {
		publishPlainRepo()
		const readSnapshot =
			mockModule.readArtifactSourceSnapshot.getMockImplementation()!
		mockModule.readArtifactSourceSnapshot.mockImplementation((input) =>
			input.commit === ref ? Promise.resolve(null) : readSnapshot(input),
		)
		await expect(
			loadAccessiblePackageFilesData({
				env,
				request: new Request(
					`https://example.com/@kentcdodds/notes/tree/${ref}`,
				),
				username: 'kentcdodds',
				kodyId: 'notes',
				selectedPath: '',
				ref,
			}),
		).resolves.toBeNull()
	},
)

test('plain repo tree loads live HEAD via entity_sources.repo_id for guests', async () => {
	publishPlainRepo()
	const data = await loadAccessiblePackageFilesData({
		env,
		request: new Request('https://example.com/@kentcdodds/notes/tree/main'),
		username: 'kentcdodds',
		kodyId: 'notes',
		selectedPath: '',
		ref: 'main',
	})
	expect(data).toMatchObject({
		ok: true,
		title: '@kentcdodds/notes',
		username: 'kentcdodds',
		kodyId: 'notes',
		hasPackage: false,
		viewerIsOwner: false,
		isPrivate: false,
		isListed: false,
		filesBasePath: '/@kentcdodds/notes/tree/main',
		backHref: '/@kentcdodds/notes',
		description: 'Plain notes repo',
		// Indexed commit is what the identity-icon route can serve.
		iconUrl: '/@kentcdodds/notes/icon/idxabc1',
		imageBaseHref: null,
	})
	expect(mockModule.loadPackagePage).toHaveBeenLastCalledWith(
		expect.objectContaining({ includeManagementDetails: false }),
	)
	expect(data?.paths).toEqual(
		expect.arrayContaining(['README.md', 'docs/guide.md']),
	)
	expect(mockModule.getEntitySourceById).toHaveBeenCalledWith(
		env.APP_DB,
		'src-plain-1',
	)
	expect(mockModule.resolveArtifactSourceHead).toHaveBeenCalledWith(
		env,
		'artifacts-repo-1',
		expect.anything(),
	)
	expect(mockModule.readArtifactSourceSnapshot).toHaveBeenCalledWith(
		expect.objectContaining({
			repoId: 'artifacts-repo-1',
			commit: 'headlive1',
		}),
	)
})

test('plain repo files fall back to Artifacts HEAD tree when publish snapshots are empty', async () => {
	publishPlainRepo()
	mockModule.readPublishedSourceSnapshot.mockResolvedValue(null)
	mockModule.readArtifactSourceSnapshot.mockResolvedValue(null)
	mockModule.readArtifactTreeAtCommit.mockResolvedValue({
		'README.md': '# From HEAD\n',
		'package.json': '{"name":"notes"}\n',
	})
	const data = await loadPlainRepoFilesData({
		env,
		request: new Request('https://example.com/@kentcdodds/notes/tree/main'),
		ownerUserId: 'owner-1',
		username: 'kentcdodds',
		kodyId: 'notes',
		repoId: 'user-repo-1',
		sourceId: 'src-plain-1',
		isPrivate: false,
		description: 'Plain notes repo',
		selectedPath: '',
		ref: 'main',
	})
	expect(data).toMatchObject({
		ok: true,
		hasPackage: false,
		iconUrl: '/@kentcdodds/notes/icon/idxabc1',
		imageBaseHref: null,
	})
	expect(data?.paths).toEqual(
		expect.arrayContaining(['README.md', 'package.json']),
	)
	expect(mockModule.readArtifactTreeAtCommit).toHaveBeenCalledWith(
		expect.objectContaining({
			repoId: 'artifacts-repo-1',
			commit: 'headlive1',
		}),
	)
})

test('loadOwnerPackageReadme prefers the published snapshot when present', async () => {
	mockModule.getEntitySourceById.mockResolvedValue(entitySource)
	mockModule.loadPackageSourceBySourceId.mockResolvedValue({
		source: entitySource,
		manifest: { name: 'sentry', version: '1.0.0' },
		files: { 'README.md': '# Published README\n' },
		snapshotCreatedAt: '2026-01-01T00:00:00.000Z',
	} as never)
	const readme = await loadOwnerPackageReadme({
		env,
		request: new Request('https://example.com/@kentcdodds/sentry'),
		userId: ownerIdFromStored('owner-1'),
		sourceId: 'src-1',
	})
	expect(readme).toEqual({
		content: '# Published README',
		commit: 'abc123',
	})
	expect(mockModule.readArtifactTreeAtCommit).not.toHaveBeenCalled()
})

test('loadOwnerPackageReadme does not fall through to HEAD when published snapshot has no README', async () => {
	mockModule.getEntitySourceById.mockResolvedValue(entitySource)
	mockModule.loadPackageSourceBySourceId.mockResolvedValue({
		source: entitySource,
		manifest: { name: 'sentry', version: '1.0.0' },
		files: { 'package.json': '{"name":"sentry"}\n' },
		snapshotCreatedAt: '2026-01-01T00:00:00.000Z',
	} as never)
	mockModule.readArtifactTreeAtCommit.mockResolvedValue({
		'README.md': '# Secret HEAD README\n',
	})
	const readme = await loadOwnerPackageReadme({
		env,
		request: new Request('https://example.com/@kentcdodds/sentry'),
		userId: ownerIdFromStored('owner-1'),
		sourceId: 'src-1',
	})
	expect(readme).toEqual({ content: null, commit: null })
	expect(mockModule.readArtifactTreeAtCommit).not.toHaveBeenCalled()
})

test('loadOwnerPackageReadme does not fall through to HEAD when published snapshot load fails', async () => {
	mockModule.getEntitySourceById.mockResolvedValue(entitySource)
	mockModule.loadPackageSourceBySourceId.mockRejectedValue(
		new Error('R2 timeout'),
	)
	mockModule.readArtifactTreeAtCommit.mockResolvedValue({
		'README.md': '# Secret HEAD README\n',
	})
	const readme = await loadOwnerPackageReadme({
		env,
		request: new Request('https://example.com/@kentcdodds/sentry'),
		userId: ownerIdFromStored('owner-1'),
		sourceId: 'src-1',
	})
	expect(readme).toEqual({ content: null, commit: null })
	expect(mockModule.readArtifactTreeAtCommit).not.toHaveBeenCalled()
})

test('plain repo private raw marks isPrivate when the page is private', async () => {
	publishPlainRepo({
		files: { 'logo.png': png },
		viewerIsOwner: true,
		isPrivate: true,
	})
	mockModule.readArtifactFileAtCommit.mockResolvedValue(pngBytes)
	const result = await loadAccessiblePackageFileRaw({
		env,
		request: new Request(
			'https://example.com/@kentcdodds/notes/raw/main/logo.png',
		),
		username: 'kentcdodds',
		kodyId: 'notes',
		selectedPath: 'logo.png',
		ref: 'main',
	})
	expect(result).toMatchObject({ kind: 'ok', isPrivate: true })
	expect(mockModule.readArtifactFileAtCommit).toHaveBeenCalledWith(
		expect.objectContaining({ onGitFetch: expect.any(Function) }),
	)
})

test('accessible files return null when loadPackagePage denies the viewer', async () => {
	mockModule.loadPackagePage.mockResolvedValue({ kind: 'not_found' })
	expect(
		await loadAccessiblePackageFilesData({
			env,
			request: new Request('https://example.com/@kentcdodds/notes/tree/main'),
			username: 'kentcdodds',
			kodyId: 'notes',
			selectedPath: '',
		}),
	).toBeNull()
	expect(
		await loadAccessiblePackageFileRaw({
			env,
			request: new Request(
				'https://example.com/@kentcdodds/notes/raw/main/README.md',
			),
			username: 'kentcdodds',
			kodyId: 'notes',
			selectedPath: 'README.md',
		}),
	).toEqual({ kind: 'not-found' })

	mockModule.loadPackagePage.mockResolvedValue({ kind: 'unauthorized' })
	expect(
		await loadAccessiblePackageFileRaw({
			env,
			request: new Request(
				'https://example.com/@kentcdodds/notes/raw/main/README.md',
			),
			username: 'kentcdodds',
			kodyId: 'notes',
			selectedPath: 'README.md',
		}),
	).toEqual({ kind: 'not-found' })
})

const skillGetSource = "export const skillGet = 'skill'\n"

const privateSkillsPackage: SavedPackageRecord = {
	id: 'pkg-skills',
	userId: ownerIdFromStored('owner-1'),
	name: '@kentcdodds/skills',
	kodyId: 'skills',
	description: 'Private skills',
	tags: [],
	searchText: null,
	sourceId: 'src-1',
	hasApp: false,
	hasSkills: true,
	hidden: false,
	isPrivate: true,
	isInternetVisible: false,
	lockedAt: null,
	createdAt: '2026-01-01T00:00:00.000Z',
	updatedAt: '2026-01-01T00:00:00.000Z',
}

/** `loadPackagePage` only resolves an unlisted package for readers. */
function publishPrivateSkillsPackage({ viewerIsOwner = true } = {}) {
	mockModule.loadPackagePage.mockResolvedValue(
		plainRepoPage({
			kodyId: 'skills',
			hasPackage: true,
			viewerIsOwner,
			viewerCanManage: viewerIsOwner,
			loggedIn: viewerIsOwner,
			ownerPackage: plainRepoOwnerPackage({
				id: 'pkg-skills',
				name: '@kentcdodds/skills',
				kodyId: 'skills',
				sourceId: 'src-1',
				isPrivate: true,
			}),
		}),
	)
	mockModule.getSavedPackageById.mockResolvedValue(privateSkillsPackage)
	mockModule.getEntitySourceById.mockResolvedValue(entitySource)
	mockModule.getUserSocialRowByUsername.mockResolvedValue(
		ownerSocialRow('public'),
	)
	mockModule.resolveArtifactSourceHead.mockResolvedValue({
		branch: 'main',
		commit: 'abc123',
	})
	mockModule.readPublishedSourceSnapshot.mockResolvedValue(
		publishedSnapshot({
			'README.md': '# Skills\n',
			'src/skill-get.ts': skillGetSource,
		}),
	)
	mockModule.readArtifactFileAtCommit.mockResolvedValue(null)
	mockModule.readAuthenticatedAppUser.mockResolvedValue(
		viewerIsOwner ? viewer('owner-1') : null,
	)
}

function loadSkillGetRaw(
	extra: Partial<Parameters<typeof loadAccessiblePackageFileRaw>[0]> = {},
) {
	return loadAccessiblePackageFileRaw({
		env,
		request: new Request(
			'https://kody.codes/@kentcdodds/skills/raw/main/src/skill-get.ts',
		),
		username: 'kentcdodds',
		kodyId: 'skills',
		selectedPath: 'src/skill-get.ts',
		ref: 'main',
		...extra,
	})
}

test('owner reads their private unlisted package source as text at /raw/main/', async () => {
	publishPrivateSkillsPackage()
	const result = await loadSkillGetRaw()
	expect(result).toMatchObject({
		kind: 'ok',
		contentType: 'text/plain; charset=utf-8',
		disposition: 'inline',
		filename: 'skill-get.ts',
		isPrivate: true,
	})
	expect(result.kind === 'ok' && new TextDecoder().decode(result.bytes)).toBe(
		skillGetSource,
	)
	expect(mockModule.readPublishedSourceSnapshot).toHaveBeenCalledWith(
		expect.objectContaining({ publishedCommit: 'abc123' }),
	)
})

test('private package raw 404s for viewers without access and missing files', async () => {
	publishPrivateSkillsPackage({ viewerIsOwner: false })
	expect(await loadSkillGetRaw()).toEqual({ kind: 'not-found' })
	expect(mockModule.getSavedPackageById).not.toHaveBeenCalled()

	publishPrivateSkillsPackage()
	expect(await loadSkillGetRaw({ selectedPath: 'src/missing.ts' })).toEqual({
		kind: 'not-found',
	})
})

test('raw forwards a bearer-authenticated viewer to the package page gate', async () => {
	publishPrivateSkillsPackage()
	const tokenViewer = viewer('owner-1').mcpUser
	await loadSkillGetRaw({ viewer: tokenViewer })
	expect(mockModule.loadPackagePage).toHaveBeenCalledWith(
		expect.objectContaining({ viewer: tokenViewer }),
	)
	await loadSkillGetRaw({ viewer: null })
	expect(mockModule.loadPackagePage).toHaveBeenLastCalledWith(
		expect.objectContaining({ viewer: null }),
	)
})

test('raw forwards an org-bound credential to the package page gate', async () => {
	publishPrivateSkillsPackage()
	const tokenViewer = viewer('owner-1').mcpUser
	const viewerToken = {
		fixedOrgId: 'owner-1',
		credential: {
			kind: 'api-token' as const,
			id: 'token-1',
			orgId: ownerIdFromStored('owner-1'),
			scopes: ['package:read' as const],
			profileId: 'profile-1',
		},
	}
	const ownOrg = await loadSkillGetRaw({
		viewer: tokenViewer,
		viewerToken,
	})
	expect(ownOrg).toMatchObject({ kind: 'ok', isPrivate: true })
	expect(mockModule.loadPackagePage).toHaveBeenCalledTimes(1)
	expect(mockModule.loadPackagePage).toHaveBeenLastCalledWith(
		expect.objectContaining({ viewer: tokenViewer, viewerToken }),
	)
})

test.each(['missing-branch', 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'])(
	'account package files do not use the current snapshot for missing ref %s',
	async (ref) => {
		publishPrivateSkillsPackage()
		mockModule.readPublishedSourceSnapshot.mockResolvedValue(null)
		mockModule.loadPackageSourceBySourceId.mockResolvedValue({
			files: { 'src/skill-get.ts': skillGetSource },
		} as never)
		await expect(
			loadAccessiblePackageFilesData({
				env,
				request: new Request(
					`https://example.com/@kentcdodds/skills/tree/${ref}`,
				),
				username: 'kentcdodds',
				kodyId: 'skills',
				selectedPath: 'src/skill-get.ts',
				ref,
			}),
		).resolves.toBeNull()
		await expect(loadSkillGetRaw({ ref })).resolves.toEqual({
			kind: 'not-found',
		})
		expect(mockModule.loadPackageSourceBySourceId).not.toHaveBeenCalled()
	},
)

test('workspace files use the lightweight package view without repository actions', async () => {
	publishPlainRepo()
	const data = await loadAccessiblePackageFilesData({
		env,
		request: new Request('https://example.com/@kentcdodds/notes/tree/main'),
		username: 'kentcdodds',
		kodyId: 'notes',
		selectedPath: '',
		ref: 'main',
		includeRepoActions: false,
	})
	expect(data?.paths).toContain('README.md')
	expect(data?.repoActions).toBeUndefined()
	expect(mockModule.loadPackagePage).toHaveBeenLastCalledWith(
		expect.objectContaining({ view: 'files' }),
	)
})

test('files above the raw size cap get no Raw link', async () => {
	publishPrivateSkillsPackage()
	mockModule.readPublishedSourceSnapshot.mockResolvedValue(
		publishedSnapshot({
			'data/large.csv': 'a'.repeat(maxPackageFilePreviewBytes + 1),
		}),
	)
	expect(
		await loadAccessiblePackageFilesData({
			env,
			request: new Request(
				'https://kody.codes/@kentcdodds/skills/tree/main/data/large.csv',
			),
			username: 'kentcdodds',
			kodyId: 'skills',
			selectedPath: 'data/large.csv',
			ref: 'main',
		}),
	).toMatchObject({ kind: 'file', rawHref: null })
})

test('plain repo UI, raw, and root README use native pinned reads without full-tree Git fallback', async () => {
	const fullCommit = 'c'.repeat(40)
	publishPlainRepo({
		headCommit: fullCommit,
		isPrivate: true,
		viewerIsOwner: true,
	})
	mockModule.readPublishedSourceSnapshot.mockResolvedValue(null)
	mockModule.readArtifactSourceSnapshot.mockResolvedValue(null)
	mockModule.readArtifactTreeAtCommit.mockClear()
	mockModule.readArtifactFileAtCommit.mockClear()
	mockModule.readNativeArtifactFilesViewAtCommit.mockResolvedValueOnce({
		kind: 'ok',
		view: {
			paths: ['README.md', 'src/app.ts'],
			selectedPath: 'src/app.ts',
			kind: 'file',
			content: 'export const x = 1\n',
			contentPath: 'src/app.ts',
			contentKind: 'code',
			language: 'ts',
			contentByteLength: 19,
			children: [],
		},
	})
	mockModule.readNativeArtifactRawFileAtCommit.mockResolvedValueOnce({
		kind: 'ok',
		bytes: pngBytes,
	})
	mockModule.readNativeArtifactRootReadmeAtCommit.mockResolvedValueOnce({
		kind: 'ok',
		content: '# Native README',
	})

	// UI file view via abbreviated SHA matching HEAD (expanded to full 40-char SHA)
	const ui = await loadAccessiblePackageFilesData({
		env,
		request: new Request(
			`https://example.com/@kentcdodds/notes/tree/${fullCommit.slice(0, 7)}/src/app.ts`,
		),
		username: 'kentcdodds',
		kodyId: 'notes',
		selectedPath: 'src/app.ts',
		ref: fullCommit.slice(0, 7),
		includeRepoActions: false,
	})
	expect(ui).toMatchObject({
		ok: true,
		viewedCommit: fullCommit,
		selectedPath: 'src/app.ts',
		content: 'export const x = 1\n',
		isPrivate: true,
	})

	// Raw file via HEAD alias
	const raw = await loadAccessiblePackageFileRaw({
		env,
		request: new Request(
			'https://example.com/@kentcdodds/notes/raw/HEAD/logo.png',
		),
		username: 'kentcdodds',
		kodyId: 'notes',
		selectedPath: 'logo.png',
		ref: 'HEAD',
	})
	expect(raw).toMatchObject({
		kind: 'ok',
		bytes: pngBytes,
		contentType: 'image/png',
		disposition: 'inline',
		filename: 'logo.png',
		isPrivate: true,
	})

	// Root README for plain repo (no published_commit)
	const readme = await loadOwnerPackageReadme({
		env,
		request: new Request('https://example.com/@kentcdodds/notes'),
		userId: ownerIdFromStored('owner-1'),
		sourceId: 'src-plain-1',
	})
	expect(readme).toEqual({ content: '# Native README', commit: fullCommit })

	expect(mockModule.readArtifactTreeAtCommit).not.toHaveBeenCalled()
	expect(mockModule.readArtifactFileAtCommit).not.toHaveBeenCalled()
})

test('only an explicit workspace preview skips collecting the other paths on a plain repo', async () => {
	const commit = 'e'.repeat(40)
	publishPlainRepo({ headCommit: commit })
	mockModule.readArtifactSourceSnapshot.mockResolvedValue(null)
	const native = mockModule.readNativeArtifactFilesViewAtCommit
	native.mockClear()
	mockModule.readArtifactTreeAtCommit.mockClear()
	const target = {
		env,
		username: 'kentcdodds',
		kodyId: 'notes',
		selectedPath: 'guide.txt',
		includeRepoActions: false,
	}
	for (const filePreviewOnly of [true, undefined]) {
		native.mockResolvedValueOnce({
			kind: 'ok',
			view: {
				paths: filePreviewOnly ? ['guide.txt'] : ['README.md', 'guide.txt'],
				selectedPath: 'guide.txt',
				kind: 'file',
				content: 'Guide',
				contentPath: 'guide.txt',
				contentKind: 'text',
				language: 'plaintext',
				contentByteLength: 5,
				children: [],
			},
		})
		const page = await loadAccessiblePackageFilesData({
			...target,
			request: new Request(
				'https://example.com/@kentcdodds/notes/tree/main/guide.txt',
			),
			...(filePreviewOnly ? { filePreviewOnly: true } : {}),
		})
		expect(native.mock.lastCall?.[0].filePreviewOnly).toBe(filePreviewOnly)
		expect(page).toMatchObject({
			content: 'Guide',
			viewedCommit: commit,
			rawHref: expect.stringContaining('/raw/main/guide.txt'),
		})
		expect(page?.paths).toEqual(
			filePreviewOnly ? ['guide.txt'] : ['README.md', 'guide.txt'],
		)
	}
	expect(native).toHaveBeenCalledTimes(2)
	expect(mockModule.readArtifactTreeAtCommit).not.toHaveBeenCalled()
})

test('plain repo native path preserves snapshot precedence and does not fall back to Git on definitive miss, 413, or native failure', async () => {
	const fullCommit = 'd'.repeat(40)
	publishPlainRepo({ headCommit: fullCommit })
	mockModule.readNativeArtifactFilesViewAtCommit.mockClear()
	mockModule.readNativeArtifactRawFileAtCommit.mockClear()
	mockModule.readArtifactTreeAtCommit.mockClear()

	// Snapshot precedence: KV snapshot wins without calling native readers
	const fromSnapshot = await loadAccessiblePackageFilesData({
		env,
		request: new Request('https://example.com/@kentcdodds/notes/tree/main'),
		username: 'kentcdodds',
		kodyId: 'notes',
		selectedPath: '',
		ref: 'main',
		includeRepoActions: false,
	})
	expect(fromSnapshot?.paths).toContain('README.md')
	expect(mockModule.readNativeArtifactFilesViewAtCommit).not.toHaveBeenCalled()

	// Snapshot miss + definitive native miss -> no full-clone fallback
	mockModule.readPublishedSourceSnapshot.mockResolvedValue(null)
	mockModule.readArtifactSourceSnapshot.mockResolvedValue(null)
	mockModule.readNativeArtifactRawFileAtCommit.mockResolvedValueOnce({
		kind: 'not-found',
	})
	await expect(
		loadAccessiblePackageFileRaw({
			env,
			request: new Request(
				'https://example.com/@kentcdodds/notes/raw/main/absent.txt',
			),
			username: 'kentcdodds',
			kodyId: 'notes',
			selectedPath: 'absent.txt',
			ref: 'main',
		}),
	).resolves.toEqual({ kind: 'not-found' })

	// Snapshot miss + 413 too-large -> returns too-large without full-clone fallback
	mockModule.readNativeArtifactRawFileAtCommit.mockResolvedValueOnce({
		kind: 'too-large',
	})
	await expect(
		loadAccessiblePackageFileRaw({
			env,
			request: new Request(
				'https://example.com/@kentcdodds/notes/raw/main/big.bin',
			),
			username: 'kentcdodds',
			kodyId: 'notes',
			selectedPath: 'big.bin',
			ref: 'main',
		}),
	).resolves.toEqual({ kind: 'too-large' })

	// Snapshot miss + native outage/error -> fail closed, no full-clone fallback
	mockModule.readNativeArtifactRawFileAtCommit.mockRejectedValueOnce(
		new Error('Artifacts service unavailable'),
	)
	await expect(
		loadAccessiblePackageFileRaw({
			env,
			request: new Request(
				'https://example.com/@kentcdodds/notes/raw/main/README.md',
			),
			username: 'kentcdodds',
			kodyId: 'notes',
			selectedPath: 'README.md',
			ref: 'main',
		}),
	).resolves.toEqual({ kind: 'not-found' })

	mockModule.readNativeArtifactFilesViewAtCommit.mockRejectedValueOnce(
		new Error('Artifacts returned a different commit than requested.'),
	)
	await expect(
		loadAccessiblePackageFilesData({
			env,
			request: new Request(
				`https://example.com/@kentcdodds/notes/tree/${'e'.repeat(40)}`,
			),
			username: 'kentcdodds',
			kodyId: 'notes',
			selectedPath: '',
			ref: 'e'.repeat(40),
			includeRepoActions: false,
		}),
	).resolves.toBeNull()

	expect(mockModule.readArtifactTreeAtCommit).not.toHaveBeenCalled()
})

test('plain repo native reads never bypass loadPackagePage or named-ref access controls', async () => {
	const fullCommit = 'f'.repeat(40)
	publishPlainRepo({ headCommit: fullCommit, viewerIsOwner: false })
	mockModule.readPublishedSourceSnapshot.mockResolvedValue(null)
	mockModule.readArtifactSourceSnapshot.mockResolvedValue(null)
	mockModule.readNativeArtifactRawFileAtCommit.mockClear()
	mockModule.readNativeArtifactFilesViewAtCommit.mockClear()

	// Non-owner cannot resolve a named ref (release)
	await expect(
		loadAccessiblePackageFileRaw({
			env,
			request: new Request(
				'https://example.com/@kentcdodds/notes/raw/release/README.md',
			),
			username: 'kentcdodds',
			kodyId: 'notes',
			selectedPath: 'README.md',
			ref: 'release',
		}),
	).resolves.toEqual({ kind: 'not-found' })
	expect(mockModule.readNativeArtifactRawFileAtCommit).not.toHaveBeenCalled()

	// Denied by loadPackagePage -> never touches native readers
	mockModule.loadPackagePage.mockResolvedValueOnce({ kind: 'not_found' })
	await expect(
		loadAccessiblePackageFileRaw({
			env,
			request: new Request(
				`https://example.com/@kentcdodds/notes/raw/${fullCommit}/README.md`,
			),
			username: 'kentcdodds',
			kodyId: 'notes',
			selectedPath: 'README.md',
			ref: fullCommit,
		}),
	).resolves.toEqual({ kind: 'not-found' })
	expect(mockModule.readNativeArtifactRawFileAtCommit).not.toHaveBeenCalled()
})

async function observeFileLoad(
	path: string,
	load: (request: Request) => Promise<unknown>,
) {
	const request = new Request('https://example.test' + path)
	const markers = channel(workloadChannelName)
	const messages: Array<unknown> = []
	const record = (message: unknown) => {
		messages.push(message)
	}
	markers.subscribe(record)
	try {
		return await runWithRequestContext(request, async () => {
			const trace = startFileRequest(request)!
			const result = await load(request)
			trace.headers()
			return { result, messages, last: messages.at(-1) }
		})
	} finally {
		markers.unsubscribe(record)
	}
}

test('listing snapshots record the selected view without extra reads or file contents', async () => {
	publishListing({
		files: {
			'README.md': '# Local sample',
			'sibling.txt': 'additional content',
		},
	})
	const { result, last, messages } = await observeFileLoad(
		'/@kentcdodds/sentry/tree/main/README.md',
		(request) =>
			loadCommunityPackageFilesData({
				env,
				request,
				listingId: 'listing-1',
				selectedPath: 'README.md',
				ref: 'main',
			}),
	)
	expect(result).toMatchObject({ ok: true, content: '# Local sample' })
	expect(mockModule.readPublishedSourceSnapshot).toHaveBeenCalledTimes(1)
	expect(mockModule.readArtifactTreeAtCommit).not.toHaveBeenCalled()
	expect(last).toMatchObject({
		fileProgress: {
			fileSource: 'listing',
			fileReader: 'published',
			readerHit: true,
			fileView: 'markdown',
			viewPaths: 2,
			highlightMs: expect.any(Number),
			namedRef: false,
		},
	})
	expect(JSON.stringify(messages)).not.toMatch(
		/README|sibling|Local sample|kentcdodds|additional content/,
	)
})

test('named package refs separate tree retries, a second raw fetch and the bytes selected for download', async () => {
	publishPrivateSkillsPackage()
	mockModule.resolveArtifactSourceNamedRef.mockResolvedValue('release-commit')
	mockModule.readPublishedSourceSnapshot.mockResolvedValue(null)
	mockModule.readArtifactSourceSnapshot.mockResolvedValue(null)
	mockModule.readArtifactTreeAtCommit.mockImplementation(async ({ trace }) => {
		trace?.phase('git_fetch')
		trace?.decoded(99)
		trace?.phase('git_fetch')
		trace?.decoded(1024)
		return { 'src/skill-get.ts': 'tree fallback' }
	})
	mockModule.readArtifactFileAtCommit.mockImplementation(
		async ({ onGitFetch }) => {
			onGitFetch?.()
			return new TextEncoder().encode('selected')
		},
	)
	const { result, messages, last } = await observeFileLoad(
		'/@kentcdodds/skills/raw/release/src/skill-get.ts',
		(request) => loadSkillGetRaw({ request, ref: 'release' }),
	)
	expect(result).toMatchObject({
		kind: 'ok',
		bytes: new TextEncoder().encode('selected'),
	})
	expect(last).toMatchObject({
		fileProgress: {
			fileSource: 'package',
			fileReader: 'git',
			readerHit: true,
			namedRef: true,
			namedGitFetches: 2,
			namedGitFiles: 2,
			namedGitBytes: 1123,
			rawGitFetches: 1,
			fileRawSource: 'artifact_file',
			rawBytes: 8,
		},
	})
	expect(JSON.stringify(messages)).not.toMatch(
		/release|skill-get|selected|tree fallback|kentcdodds/,
	)
	expect(mockModule.readArtifactFileAtCommit).toHaveBeenCalledTimes(1)
	expect(mockModule.readArtifactTreeAtCommit).toHaveBeenCalledTimes(1)
})
