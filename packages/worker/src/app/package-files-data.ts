import {
	startRepoRead,
	type RepoReadTrace,
} from '#worker/usage/workload-trace.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	skillFileReadResource,
	type SkillReadResource,
} from '#worker/package-registry/skill-read-events.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { getOwnerUsernameFromListingName } from '#worker/community/public-urls.ts'
import { getCommunityListingById } from '#worker/community/repo.ts'
import { getUserSocialRowByUsername } from '#worker/community/profile-repo.ts'
import type { PackageSourceViewerToken } from '#worker/authorization/package-viewer-access.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { loadPackageSourceBySourceId } from '#worker/package-registry/source.ts'
import { readPublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { getCommunityListingHref } from '#universal/community-links.ts'
import {
	buildCommunityIconUrl,
	resolvePackageListIconUrl,
} from '#universal/identity-icon-urls.ts'
import {
	isPackageFilesMediaKind,
	maxPackageFilePreviewBytes,
	resolvePackageFileRawType,
	safeContentDispositionFilename,
	snapshotStringToBytes,
	type PackageFileRawType,
} from '#universal/package-file-media.ts'
import {
	buildPackageFilesView,
	fallbackDefaultBranchName,
	findDirectoryReadmePath,
	getCommunityPackageFilesHref,
	getCommunityPackageRawHref,
	getPackageRawHref,
	getPackageTreeHref,
	isPublicTreeDefaultRefAlias,
	type PackageFilesView,
} from '#universal/package-files.ts'
import {
	readArtifactFileAtCommit,
	readArtifactTreeAtCommit,
	readNativeArtifactFilesViewAtCommit,
	readNativeArtifactRawFileAtCommit,
	readNativeArtifactRootReadmeAtCommit,
} from '#worker/repo/artifact-file.ts'
import type { PackageFilesLoaderData } from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import { isGitCommitSha } from '#worker/package-registry/package-publish-lock.ts'
import { loadPackagePage } from '#app/package-page.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	highlightMarkdownFences,
	highlightSnippets,
} from '#app/highlight-code.ts'
import { plainHighlightedCode } from '#universal/highlighted-code.ts'
import type { ServerTimingEntry } from '#worker/server-timing.ts'
import { resolveCachedArtifactSourceHead } from '#worker/repo/artifact-head-cache.ts'
import { resolveArtifactSourceNamedRef } from '#worker/repo/artifacts.ts'
import { readArtifactSourceSnapshot } from '#worker/repo/artifact-source-snapshot.ts'
import {
	getRequestContext,
	recordServerTiming,
} from '#worker/request-context.ts'
import {
	getEntitySourceByEntity,
	getEntitySourceById,
} from '#worker/repo/entity-sources.ts'
import { findRootPackageDoc } from '#worker/repo/required-package-docs.ts'
import { buildPackageRepoActionsForPage } from '#app/package-repo-actions.ts'
import {
	getCommunityPackageAssetBaseHref,
	getCommunityPackageAssetBaseHrefForViewedCommit,
} from '#universal/package-readme-images.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

async function toLoaderData(input: {
	env: Env
	title: string
	backHref: string
	backLabel: string
	filesBasePath: string
	view: PackageFilesView
	serverTiming?: Array<ServerTimingEntry>
	username?: string
	kodyId?: string
	viewerIsOwner?: boolean
	viewerCanManage?: boolean
	isPrivate?: boolean
	isListed?: boolean
	/** False for plain repos that share package chrome. Defaults to true. */
	hasPackage?: boolean
	listingId?: string | null
	iconUrl?: string | null
	viewedCommit?: string | null
	assetCommit?: string | null
	rawHref?: string | null
	description?: string
	ownerProfilePublic?: boolean
}): Promise<PackageFilesLoaderData> {
	const contentKind = input.view.contentKind
	const omitText =
		isPackageFilesMediaKind(contentKind) || contentKind === 'binary'
	const content = omitText ? null : input.view.content
	const language = omitText ? null : input.view.language
	const rendered = getRequestContext()?.fileRequest?.render(
		contentKind === 'code' || contentKind === 'markdown'
			? contentKind
			: 'other',
		input.view.paths.length,
		input.view.contentByteLength,
	)
	const highlightOptions = { serverTiming: input.serverTiming }
	const contentFences =
		contentKind === 'markdown' && content
			? await highlightMarkdownFences(input.env, content, highlightOptions)
			: []
	const contentHighlighted =
		contentKind === 'code' && content
			? ((
					await highlightSnippets(
						input.env,
						[{ code: content, lang: language ?? 'plaintext' }],
						highlightOptions,
					)
				)[0] ?? plainHighlightedCode(content, language))
			: content
				? plainHighlightedCode(content, language)
				: null
	rendered?.()
	return {
		ok: true,
		title: input.title,
		backHref: input.backHref,
		backLabel: input.backLabel,
		filesBasePath: input.filesBasePath,
		selectedPath: input.view.selectedPath,
		kind: input.view.kind,
		paths: input.view.paths,
		children: input.view.children,
		content,
		contentPath: input.view.contentPath,
		viewedCommit: input.viewedCommit,
		contentKind,
		language,
		contentByteLength: input.view.contentByteLength,
		mediaHref: isPackageFilesMediaKind(contentKind)
			? (input.rawHref ?? null)
			: null,
		// `/raw/` buffers the whole blob, so it shares the preview size cap.
		rawHref:
			input.view.kind === 'file' &&
			(input.view.contentByteLength ?? 0) <= maxPackageFilePreviewBytes
				? (input.rawHref ?? null)
				: null,
		contentFences,
		contentHighlighted,
		username: input.username,
		kodyId: input.kodyId,
		viewerIsOwner: input.viewerIsOwner,
		viewerCanManage: input.viewerCanManage,
		isPrivate: input.isPrivate,
		isListed: input.isListed ?? Boolean(input.listingId),
		hasPackage: input.hasPackage,
		iconUrl: input.iconUrl ?? null,
		imageBaseHref: getCommunityPackageAssetBaseHrefForViewedCommit({
			listingId: input.listingId,
			ownerUsername: input.username,
			kodyId: input.kodyId,
			viewedCommit: input.viewedCommit,
			assetCommit: input.assetCommit,
		}),
		description: input.description,
		ownerProfilePublic: input.ownerProfilePublic,
	}
}

async function readOptionalViewerPersonalOrgId(input: {
	env: Env
	request: Request
}) {
	try {
		const user = await readAuthenticatedAppUser(input.request, input.env)
		if (!user) return null
		return personalOrgIdForPerson(user.mcpUser)
	} catch (error) {
		console.error(
			'Failed to resolve authenticated viewer for package files:',
			error,
		)
		return null
	}
}

export async function loadCommunityPackageFilesData(input: {
	env: Env
	request: Request
	listingId: string
	selectedPath: string
	ref?: string
	allowNamedRefFallback?: boolean
	serverTiming?: Array<ServerTimingEntry>
}): Promise<PackageFilesLoaderData | null> {
	const listing = await getCommunityListingById(input.env.APP_DB, {
		listingId: input.listingId,
		includeDelisted: false,
	})
	if (!listing) return null

	const ownerUsername = getOwnerUsernameFromListingName(listing.name)
	const treeRef = input.ref?.trim() ?? ''
	const [tree, viewerPersonalOrgId, ownerRow] = await Promise.all([
		loadCommunityListingPublicTree({
			env: input.env,
			request: input.request,
			listing,
			treeRef,
			allowNamedRefFallback: input.allowNamedRefFallback,
		}),
		readOptionalViewerPersonalOrgId({
			env: input.env,
			request: input.request,
		}),
		ownerUsername
			? getUserSocialRowByUsername(input.env.APP_DB, ownerUsername)
			: Promise.resolve(null),
	])
	if (!tree) return null
	const { loaded, urlRef, commit } = tree
	const files = loaded.files
	const filesBasePath = getCommunityPackageFilesHref({
		listingId: listing.id,
		ownerUsername,
		kodyId: listing.kodyId,
		ref: urlRef,
	})
	const view = buildPackageFilesView({
		files,
		selectedPath: input.selectedPath,
	})
	if (!view) return null
	const viewerOwnsListing =
		viewerPersonalOrgId != null && viewerPersonalOrgId === listing.ownerUserId

	return toLoaderData({
		env: input.env,
		title: listing.name,
		backHref: getCommunityListingHref({
			listingId: listing.id,
			ownerUsername,
			kodyId: listing.kodyId,
		}),
		backLabel: 'Repo',
		filesBasePath,
		view,
		serverTiming: input.serverTiming,
		username: ownerUsername ?? undefined,
		kodyId: listing.kodyId,
		viewerIsOwner: viewerOwnsListing,
		viewerCanManage: viewerOwnsListing,
		isPrivate: false,
		listingId: listing.id,
		iconUrl: buildCommunityIconUrl({
			listingId: listing.id,
			iconCommit: listing.iconCommit,
		}),
		viewedCommit: commit,
		assetCommit: listing.pinnedCommit,
		rawHref: view.contentPath
			? getCommunityPackageRawHref({
					listingId: listing.id,
					ownerUsername,
					kodyId: listing.kodyId,
					ref: urlRef,
					relativePath: view.contentPath,
				})
			: null,
		description: listing.description,
		ownerProfilePublic: ownerRow?.profile_visibility === 'public',
	})
}

async function resolvePublicTreeCommit(input: {
	env: Env
	request: Request
	sourceRepoId: string | null
	publishedCommit: string | null
	pinnedCommit: string
	ref: string
	allowNamedRefFallback: boolean
}): Promise<{
	commit: string | null
	defaultBranch: string
	namedRef?: true
} | null> {
	const ref = input.ref.trim()
	let headCommit: string | null = null
	let defaultBranch = fallbackDefaultBranchName
	let headLookupFailed = false
	if (input.sourceRepoId) {
		try {
			const head = await resolveCachedArtifactSourceHead(
				input.env,
				input.sourceRepoId,
				{ request: input.request },
			)
			headCommit = head.commit
			defaultBranch = head.branch?.trim() || fallbackDefaultBranchName
		} catch (error) {
			reportHandledError('resolve-public-tree-commit-head-read', error)
			headCommit = input.publishedCommit
			headLookupFailed = true
		}
	}
	if (
		isPublicTreeDefaultRefAlias(ref) ||
		((!headLookupFailed || !input.allowNamedRefFallback) &&
			ref === defaultBranch)
	) {
		return {
			commit: headCommit ?? input.publishedCommit ?? input.pinnedCommit,
			defaultBranch,
		}
	}
	if (headCommit && (headCommit === ref || headCommit.startsWith(ref))) {
		return { commit: headCommit, defaultBranch }
	}
	if (
		input.publishedCommit &&
		(input.publishedCommit === ref || input.publishedCommit.startsWith(ref))
	) {
		return { commit: input.publishedCommit, defaultBranch }
	}
	if (input.pinnedCommit === ref || input.pinnedCommit.startsWith(ref)) {
		return { commit: input.pinnedCommit, defaultBranch }
	}
	if (/^[0-9a-f]{7,40}$/i.test(ref)) {
		return { commit: ref, defaultBranch }
	}
	if (input.allowNamedRefFallback && input.sourceRepoId) {
		try {
			const commit = await resolveArtifactSourceNamedRef(
				input.env,
				input.sourceRepoId,
				ref,
			)
			if (commit) return { commit, defaultBranch, namedRef: true }
		} catch (error) {
			reportHandledError('resolve-public-tree-commit-named-ref-read', error)
		}
	}
	return null
}

function isDefaultTreeRef(ref: string, defaultBranch: string) {
	return isPublicTreeDefaultRefAlias(ref) || ref === defaultBranch
}

export function loadPublicTreeFiles(input: {
	env: Env
	request: Request
	listingId?: string | null
	sourceId: string
	sourceRepoId: string | null
	commit: string | null
	pinnedCommit: string
	allowGitFallback?: boolean
	trace?: RepoReadTrace
}) {
	return recordServerTiming(
		'files',
		() => loadPublicTreeFilesUncached(input),
		input.request,
	)
}

async function loadPublicTreeFilesUncached(input: {
	env: Env
	request: Request
	listingId?: string | null
	sourceId: string
	sourceRepoId: string | null
	commit: string | null
	pinnedCommit: string
	allowGitFallback?: boolean
	trace?: RepoReadTrace
}): Promise<{
	files: Record<string, string>
	fromPinnedSnapshot: boolean
	found: boolean
}> {
	const observation = getRequestContext(input.request)?.fileRequest
	const commit = input.commit
	if (commit && input.env.BUNDLE_ARTIFACTS_KV) {
		try {
			const recordHit = observation?.reader('published')
			const snapshot = await readPublishedSourceSnapshot({
				env: input.env,
				sourceId: input.sourceId,
				publishedCommit: commit,
			})
			if (snapshot?.files) {
				recordHit?.()
				return { files: snapshot.files, fromPinnedSnapshot: false, found: true }
			}
		} catch (error) {
			input.trace?.error()
			reportHandledError(
				'load-public-tree-files-published-snapshot-read',
				error,
			)

			// Fall through to git / the pinned snapshot.
		}
	}
	if (input.sourceRepoId && commit) {
		try {
			const recordHit = observation?.reader('artifact')
			const treeSnapshot = await readArtifactSourceSnapshot({
				env: input.env,
				repoId: input.sourceRepoId,
				commit,
			})
			if (treeSnapshot?.files) {
				recordHit?.()
				return {
					files: treeSnapshot.files,
					fromPinnedSnapshot: false,
					found: true,
				}
			}
		} catch (error) {
			input.trace?.error()
			reportHandledError('load-public-tree-files-artifact-snapshot-read', error)
		}
		if (input.allowGitFallback) {
			const recordHit = observation?.reader('git')
			const git = observation?.namedGit()
			try {
				const files = await readArtifactTreeAtCommit({
					trace: git,
					env: input.env,
					repoId: input.sourceRepoId,
					commit,
				})
				if (files) {
					recordHit?.()
					return { files, fromPinnedSnapshot: false, found: true }
				}
			} catch (error) {
				reportHandledError('load-public-tree-files-artifact-tree-read', error)
			} finally {
				git?.close()
			}
		}
	}
	if (
		input.listingId &&
		input.env.BUNDLE_ARTIFACTS_KV &&
		commit !== input.pinnedCommit
	) {
		try {
			const recordHit = observation?.reader('pinned')
			const pinnedSnapshot = await readPublishedSourceSnapshot({
				env: input.env,
				sourceId: input.sourceId,
				publishedCommit: input.pinnedCommit,
			})
			if (pinnedSnapshot?.files) {
				recordHit?.()
				return {
					files: pinnedSnapshot.files,
					fromPinnedSnapshot: true,
					found: true,
				}
			}
		} catch (error) {
			reportHandledError('load-public-tree-files-pinned-snapshot-read', error)
			// Same empty-tree result as a missing pinned snapshot.
		}
	}
	return {
		files: {},
		fromPinnedSnapshot: Boolean(input.listingId),
		found: false,
	}
}

async function loadCommunityListingPublicTree(input: {
	env: Env
	request: Request
	listing: {
		id: string
		sourceId: string
		pinnedCommit: string
	}
	treeRef: string
	allowNamedRefFallback?: boolean
}) {
	const source = await getEntitySourceById(
		input.env.APP_DB,
		input.listing.sourceId,
	)
	const pin = input.listing.pinnedCommit
	let namedCommit: string | null = null
	const ref = input.treeRef
	const isAlias = isPublicTreeDefaultRefAlias(ref)
	const isPin =
		ref === pin || (/^[0-9a-f]{7,40}$/i.test(ref) && pin.startsWith(ref))
	let defaultBranch = fallbackDefaultBranchName
	// Like an owner-readable branch, the exact commit of a failed build can
	// exist only in Git. Guests still resolve the published pin exclusively.
	if (
		!isPin &&
		input.allowNamedRefFallback &&
		source?.repo_id &&
		isGitCommitSha(ref)
	) {
		namedCommit = ref
	} else if (!isPin && source?.repo_id) {
		try {
			const head = await resolveCachedArtifactSourceHead(
				input.env,
				source.repo_id,
				{
					request: input.request,
				},
			)
			defaultBranch = head.branch?.trim() || fallbackDefaultBranchName
		} catch (error) {
			reportHandledError('resolve-public-tree-commit-head-read', error)
		}
		if (input.allowNamedRefFallback && !isAlias && ref !== defaultBranch) {
			try {
				namedCommit = await resolveArtifactSourceNamedRef(
					input.env,
					source.repo_id,
					ref,
				)
			} catch (error) {
				reportHandledError('resolve-public-tree-commit-named-ref-read', error)
			}
		}
	}
	if (!isAlias && !isPin && ref !== defaultBranch && !namedCommit) return null
	const commit = namedCommit ?? pin
	getRequestContext(input.request)?.fileRequest?.select(
		'listing',
		source?.user_id,
		namedCommit !== null,
	)
	const loaded = await loadPublicTreeFiles({
		env: input.env,
		request: input.request,
		sourceId: input.listing.sourceId,
		sourceRepoId: source?.repo_id ?? null,
		commit,
		pinnedCommit: pin,
		allowGitFallback: namedCommit !== null,
	})
	if (namedCommit && !loaded.found) return null
	return { source, commit, loaded, urlRef: isAlias ? defaultBranch : ref }
}

async function loadAccountPackageFilesData(input: {
	env: Env
	request: Request
	userId: string
	username: string
	packageId: string
	selectedPath: string
	ref?: string
	serverTiming?: Array<ServerTimingEntry>
	isListed?: boolean
	ownerProfilePublic: boolean
}): Promise<PackageFilesLoaderData | null> {
	const record = await getSavedPackageById(input.env.APP_DB, {
		userId: input.userId,
		packageId: input.packageId,
	})
	if (!record) return null

	const source = await getEntitySourceById(input.env.APP_DB, record.sourceId)
	const treeRef = input.ref?.trim() ?? ''
	const resolved = await resolvePublicTreeCommit({
		env: input.env,
		request: input.request,
		sourceRepoId: source?.repo_id ?? null,
		publishedCommit: source?.published_commit ?? '',
		pinnedCommit: source?.published_commit ?? '',
		ref: treeRef,
		allowNamedRefFallback: true,
	})
	if (!resolved) return null
	const observation = getRequestContext(input.request)?.fileRequest
	observation?.select('package', source?.user_id, !!resolved.namedRef)
	const loaded = await loadPublicTreeFiles({
		env: input.env,
		request: input.request,
		sourceId: record.sourceId,
		sourceRepoId: source?.repo_id ?? null,
		commit: resolved.commit,
		pinnedCommit: source?.published_commit ?? '',
		allowGitFallback: resolved.namedRef || isGitCommitSha(treeRef),
	})
	let files = loaded.files
	if (
		Object.keys(files).length === 0 &&
		(isDefaultTreeRef(treeRef, resolved.defaultBranch) ||
			resolved.commit === source?.published_commit)
	) {
		try {
			const recordHit = observation?.reader('package_source')
			const packageSource = await loadPackageSourceBySourceId({
				env: input.env,
				baseUrl: getAppBaseUrl({
					env: input.env,
					requestUrl: input.request.url,
				}),
				userId: input.userId,
				sourceId: record.sourceId,
			})
			recordHit?.()
			files = packageSource.files
		} catch (error) {
			reportHandledError('load-account-package-files-source-read', error)
			files = {}
		}
	}

	if (
		!loaded.found &&
		!isDefaultTreeRef(treeRef, resolved.defaultBranch) &&
		resolved.commit !== source?.published_commit
	)
		return null

	const view = buildPackageFilesView({
		files,
		selectedPath: input.selectedPath,
	})
	if (!view) return null

	const urlRef = isPublicTreeDefaultRefAlias(treeRef)
		? resolved.defaultBranch
		: treeRef || resolved.defaultBranch
	return toLoaderData({
		env: input.env,
		title: record.name,
		backHref: routes.communityPackage.href({
			username: input.username,
			kodyId: record.kodyId,
		}),
		backLabel: 'Repo',
		filesBasePath: getPackageTreeHref({
			username: input.username,
			kodyId: record.kodyId,
			ref: urlRef,
		}),
		view,
		serverTiming: input.serverTiming,
		username: input.username,
		kodyId: record.kodyId,
		viewerIsOwner: true,
		viewerCanManage: true,
		isPrivate: record.isPrivate,
		isListed: input.isListed === true,
		iconUrl: resolvePackageListIconUrl({
			username: input.username,
			kodyId: record.kodyId,
			listingId: null,
			listingIconCommit: null,
			publishedCommit: source?.published_commit ?? null,
		}),
		viewedCommit: resolved.commit,
		assetCommit: source?.published_commit ?? '',
		rawHref: view.contentPath
			? getPackageRawHref({
					username: input.username,
					kodyId: record.kodyId,
					ref: urlRef,
					relativePath: view.contentPath,
				})
			: null,
		description: record.description,
		ownerProfilePublic: input.ownerProfilePublic,
	})
}

/**
 * Plain repos are live at HEAD via entity_sources.repo_id. Access is gated by
 * loadPackagePage (public guests; private members/owners) before this runs.
 */
export async function loadPlainRepoFilesData(input: {
	env: Env
	request: Request
	ownerUserId: string
	username: string
	kodyId: string
	repoId: string
	sourceId: string
	isPrivate: boolean
	description: string
	selectedPath: string
	/** The workspace requests its full path list separately. */
	filePreviewOnly?: boolean
	ref?: string
	serverTiming?: Array<ServerTimingEntry>
	viewerIsOwner?: boolean
	viewerCanManage?: boolean
	ownerProfilePublic?: boolean
}): Promise<PackageFilesLoaderData | null> {
	const source = input.sourceId
		? await getEntitySourceById(input.env.APP_DB, input.sourceId)
		: await getEntitySourceByEntity(input.env.APP_DB, {
				userId: ownerIdFromStored(input.ownerUserId),
				entityKind: 'repo',
				entityId: input.repoId,
			})
	if (!source?.repo_id) return null

	const liveCommit = source.indexed_commit ?? source.published_commit ?? ''
	const treeRef = input.ref?.trim() ?? ''
	const resolved = await resolvePublicTreeCommit({
		env: input.env,
		request: input.request,
		sourceRepoId: source.repo_id,
		publishedCommit: source.published_commit ?? liveCommit,
		pinnedCommit: liveCommit,
		ref: treeRef,
		allowNamedRefFallback: input.viewerIsOwner === true,
	})
	if (!resolved) return null
	const observation = getRequestContext(input.request)?.fileRequest
	observation?.select('plain', source.user_id, !!resolved.namedRef)
	const trace = startRepoRead(input.request, source.user_id, 'repo_browse')
	const loaded = await loadPublicTreeFiles({
		trace,
		env: input.env,
		request: input.request,
		sourceId: source.id,
		sourceRepoId: source.repo_id,
		commit: resolved.commit,
		pinnedCommit: liveCommit,
	})
	// Plain repos are live-at-HEAD and usually have no publish KV snapshot.
	// Prefer pinned native object metadata (+ at most one blob read) when
	// available, falling back to a shallow Git fetch only when native
	// capabilities or canonical full-commit semantics are unavailable.
	let view: PackageFilesView | null = null
	let foundTree = loaded.found
	if (foundTree) {
		view = buildPackageFilesView({
			files: loaded.files,
			selectedPath: input.selectedPath,
		})
	} else if (resolved.commit) {
		let fallbackToGitTree = false
		try {
			const recordHit = observation?.reader('native')
			trace.phase('native')
			const nativeView = await readNativeArtifactFilesViewAtCommit({
				trace,
				env: input.env,
				repoId: source.repo_id,
				commit: resolved.commit,
				selectedPath: input.selectedPath,
				filePreviewOnly: input.filePreviewOnly,
			})
			if (nativeView.kind === 'ok') {
				recordHit?.()
				view = nativeView.view
				foundTree = true
			} else if (nativeView.kind === 'unavailable') {
				fallbackToGitTree = true
			}
		} catch (error) {
			trace.error()
			reportHandledError('load-plain-repo-files-artifact-tree-read', error)
		}
		if (fallbackToGitTree) {
			let files = loaded.files
			try {
				const recordHit = observation?.reader('git')
				trace.phase('git')
				const tree = await readArtifactTreeAtCommit({
					trace,
					env: input.env,
					repoId: source.repo_id,
					commit: resolved.commit,
				})
				if (tree) {
					recordHit?.()
					files = tree
					foundTree = true
				}
			} catch (error) {
				trace.error()
				reportHandledError('load-plain-repo-files-artifact-tree-read', error)
				files = {}
			}
			if (foundTree) {
				view = buildPackageFilesView({
					files,
					selectedPath: input.selectedPath,
				})
			}
		}
	}
	if (!foundTree) {
		if (!isDefaultTreeRef(treeRef, resolved.defaultBranch)) {
			trace.finish('missing')
			return null
		}
		view = buildPackageFilesView({
			files: {},
			selectedPath: input.selectedPath,
		})
	}
	trace.finish(
		!view || !foundTree
			? 'missing'
			: view.paths.length === 0
				? 'empty'
				: view.kind,
		undefined,
		view?.paths.length,
	)
	if (!view) return null

	const urlRef = isPublicTreeDefaultRefAlias(treeRef)
		? resolved.defaultBranch
		: treeRef || resolved.defaultBranch
	return toLoaderData({
		env: input.env,
		title: `@${input.username}/${input.kodyId}`,
		backHref: routes.communityPackage.href({
			username: input.username,
			kodyId: input.kodyId,
		}),
		backLabel: 'Repo',
		filesBasePath: getPackageTreeHref({
			username: input.username,
			kodyId: input.kodyId,
			ref: urlRef,
		}),
		view,
		serverTiming: input.serverTiming,
		username: input.username,
		kodyId: input.kodyId,
		viewerIsOwner: input.viewerIsOwner,
		viewerCanManage: input.viewerCanManage,
		isPrivate: input.isPrivate,
		isListed: false,
		hasPackage: false,
		// Identity icons only serve indexed/published commits (not live HEAD).
		iconUrl: resolvePackageListIconUrl({
			username: input.username,
			kodyId: input.kodyId,
			listingId: null,
			listingIconCommit: null,
			publishedCommit: source.indexed_commit ?? source.published_commit ?? null,
		}),
		viewedCommit: resolved.commit,
		// Plain repos have no package /assets/ publish snapshot; leave null so
		// README images are not rewritten to an unservable prefix.
		assetCommit: null,
		rawHref: view.contentPath
			? getPackageRawHref({
					username: input.username,
					kodyId: input.kodyId,
					ref: urlRef,
					relativePath: view.contentPath,
				})
			: null,
		description: input.description,
		ownerProfilePublic: input.ownerProfilePublic,
	})
}

export async function loadAccessiblePackageFilesData(input: {
	env: Env
	request: Request
	username: string
	kodyId: string
	selectedPath: string
	/** The workspace requests its full path list separately. */
	filePreviewOnly?: boolean
	ref?: string
	serverTiming?: Array<ServerTimingEntry>
	/** Org whose community installs badge the fork control (`?org=`). */
	installOrg?: string | null
	includeRepoActions?: boolean
}): Promise<PackageFilesLoaderData | null> {
	const pageInput = {
		env: input.env,
		request: input.request,
		username: input.username,
		kodyId: input.kodyId,
		installOrg: input.installOrg,
		includeManagementDetails: false,
		includeOpenMergeRequestCount: input.includeRepoActions !== false,
	}
	const detailPage =
		input.includeRepoActions === false
			? undefined
			: await loadPackagePage(pageInput)
	const page =
		detailPage ?? (await loadPackagePage({ ...pageInput, view: 'files' }))
	if (page.kind !== 'page') return null
	const loadRepoActions = () =>
		detailPage?.kind === 'page'
			? buildPackageRepoActionsForPage(detailPage, input.env, input.request)
			: undefined

	if (page.listing?.listing) {
		const data = await loadCommunityPackageFilesData({
			env: input.env,
			request: input.request,
			listingId: page.listing.listing.id,
			selectedPath: input.selectedPath,
			ref: input.ref,
			serverTiming: input.serverTiming,
			allowNamedRefFallback: page.viewerIsOwner,
		})
		if (!data) return null
		return {
			...data,
			viewerIsOwner: page.viewerIsOwner,
			viewerCanManage: page.viewerCanManage,
			viewerCanManageAccess: page.viewerCanManageAccess,
			viewerCanSeeConnectedPeople: page.viewerCanSeeConnectedPeople,
			openMergeRequestCount: page.openMergeRequestCount,
			isPrivate: page.ownerPackage?.isPrivate ?? false,
			username: page.username,
			kodyId: page.kodyId,
			description: page.listing.listing.description,
			ownerProfilePublic: page.ownerProfilePublic,
			repoActions: await loadRepoActions(),
		}
	}

	if (!page.ownerPackage) return null

	if (!page.hasPackage) {
		// loadPackagePage already gated access for public guests and private members.
		const data = await loadPlainRepoFilesData({
			env: input.env,
			request: input.request,
			ownerUserId: page.ownerUserId,
			username: page.username,
			kodyId: page.kodyId,
			repoId: page.ownerPackage.id,
			sourceId: page.ownerPackage.sourceId,
			isPrivate: page.ownerPackage.isPrivate,
			description: page.ownerPackage.description,
			selectedPath: input.selectedPath,
			filePreviewOnly: input.filePreviewOnly,
			ref: input.ref,
			serverTiming: input.serverTiming,
			viewerIsOwner: page.viewerIsOwner,
			viewerCanManage: page.viewerCanManage,
			ownerProfilePublic: page.ownerProfilePublic,
		})
		return data
			? {
					...data,
					repoActions: await loadRepoActions(),
				}
			: null
	}

	if (!page.viewerIsOwner) return null
	const data = await loadAccountPackageFilesData({
		env: input.env,
		request: input.request,
		userId: page.ownerUserId,
		username: page.username,
		packageId: page.ownerPackage.id,
		selectedPath: input.selectedPath,
		ref: input.ref,
		serverTiming: input.serverTiming,
		isListed: page.ownerPackage.hasCommunityListing,
		ownerProfilePublic: page.ownerProfilePublic,
	})
	if (!data) return null
	return {
		...data,
		viewerCanManage: page.viewerCanManage,
		viewerCanManageAccess: page.viewerCanManageAccess,
		viewerCanSeeConnectedPeople: page.viewerCanSeeConnectedPeople,
		openMergeRequestCount: page.openMergeRequestCount,
		description: page.ownerPackage.description,
		repoActions: await loadRepoActions(),
	}
}

/**
 * Files for a listing with the viewer's repo actions whenever the package page
 * resolves (the same payload as the canonical files API). Falls back to the
 * public listing tree, which carries no viewer actions.
 */
export async function loadListingFilesData(input: {
	env: Env
	request: Request
	listingId: string
	selectedPath: string
	ref?: string
	serverTiming?: Array<ServerTimingEntry>
	/** Skips the listing lookup when the URL already names the package. */
	packagePath?: { username: string; kodyId: string }
	installOrg?: string | null
}): Promise<PackageFilesLoaderData | null> {
	const packagePath =
		input.packagePath ?? (await resolveListingPackagePath(input))
	if (packagePath) {
		const data = await loadAccessiblePackageFilesData({
			env: input.env,
			request: input.request,
			username: packagePath.username,
			kodyId: packagePath.kodyId,
			selectedPath: input.selectedPath,
			ref: input.ref,
			serverTiming: input.serverTiming,
			installOrg: input.installOrg,
		})
		if (data) return data
	}
	return loadCommunityPackageFilesData({
		env: input.env,
		request: input.request,
		listingId: input.listingId,
		selectedPath: input.selectedPath,
		ref: input.ref,
		serverTiming: input.serverTiming,
	})
}

async function resolveListingPackagePath(input: {
	env: Env
	listingId: string
}) {
	const listing = await getCommunityListingById(input.env.APP_DB, {
		listingId: input.listingId,
		includeDelisted: false,
	})
	const username = listing
		? getOwnerUsernameFromListingName(listing.name)
		: null
	return listing && username ? { username, kodyId: listing.kodyId } : null
}

export async function loadPackagePageHasAgentsDocs(input: {
	env: Env
	request: Request
	listingId?: string | null
	listingSnapshot?: { sourceId: string; pinnedCommit: string } | null
	ownerSourceId?: string | null
	viewerIsOwner: boolean
	ownerUserId?: string
}): Promise<boolean> {
	if (
		(input.listingSnapshot || input.listingId) &&
		input.env.BUNDLE_ARTIFACTS_KV
	) {
		try {
			const listing =
				input.listingSnapshot ??
				(input.listingId
					? await getCommunityListingById(input.env.APP_DB, {
							listingId: input.listingId,
							includeDelisted: false,
						})
					: null)
			const snapshot = listing
				? await readPublishedSourceSnapshot({
						env: input.env,
						sourceId: listing.sourceId,
						publishedCommit: listing.pinnedCommit,
					})
				: null
			if (snapshot?.files) {
				return findRootPackageDoc(snapshot.files, 'AGENTS.md') != null
			}
		} catch (error) {
			reportHandledError(
				'load-package-page-has-agents-docs-listing-snapshot-read',
				error,
			)

			// Listing pages stay up when the snapshot read fails; hide the
			// Agent docs link instead of 404ing visitors on a dead tree URL.
		}
	}
	if (!input.viewerIsOwner || !input.ownerSourceId) return false
	const user = await readAuthenticatedAppUser(input.request, input.env)
	if (!user) return false
	try {
		const loaded = await loadPackageSourceBySourceId({
			env: input.env,
			baseUrl: getAppBaseUrl({
				env: input.env,
				requestUrl: input.request.url,
			}),
			userId: input.ownerUserId ?? user.request.org.id,
			sourceId: input.ownerSourceId,
		})
		return findRootPackageDoc(loaded.files, 'AGENTS.md') != null
	} catch (error) {
		reportHandledError(
			'load-package-page-has-agents-docs-owner-source-read',
			error,
		)

		return false
	}
}

/**
 * README `<img>` opt-in. Listing README is the pin `/assets/` serves.
 * Owner fallback README is the published snapshot (`loadOwnerPackageReadme`),
 * or Artifacts HEAD for plain repos that have no publish KV snapshot.
 * Opt in only when that viewed README commit equals the blob `/assets/`
 * serves: listing pin when listed, otherwise published.
 */
export function resolvePackagePageReadmeImageBaseHref(input: {
	listingId?: string | null
	ownerUsername: string
	kodyId: string
	usedListingReadme: boolean
	/** Commit the README markdown was read from (published snapshot or live HEAD). */
	readmeCommit?: string | null
	publishedCommit?: string | null
	pinnedCommit?: string | null
}) {
	if (input.usedListingReadme) {
		return getCommunityPackageAssetBaseHref({
			listingId: input.listingId,
			ownerUsername: input.ownerUsername,
			kodyId: input.kodyId,
		})
	}
	const viewedReadmeCommit =
		input.readmeCommit?.trim() || input.publishedCommit?.trim() || ''
	// `/assets/` serves the listing pin or the published snapshot — never a
	// live HEAD tree. Do not fall back assetCommit to the viewed README
	// commit: that would opt in plain-repo HEAD readmes when no pin/publish
	// commit was passed.
	const assetCommit =
		input.pinnedCommit?.trim() || input.publishedCommit?.trim() || ''
	return getCommunityPackageAssetBaseHrefForViewedCommit({
		listingId: input.listingId,
		ownerUsername: input.ownerUsername,
		kodyId: input.kodyId,
		viewedCommit: viewedReadmeCommit,
		assetCommit,
	})
}

function readmeFromFiles(files: Record<string, string>): string | null {
	const path = findDirectoryReadmePath(files, '')
	if (!path) return null
	const content = files[path]?.trim()
	return content ? content : null
}

export type OwnerPackageReadme = {
	content: string | null
	/** Commit the README text was loaded from, when known. */
	commit: string | null
}

/**
 * Owner detail README. Prefer the published package snapshot; when that is
 * missing (plain repos have none), read the same Artifacts HEAD tree the
 * Files tab uses so detail and Files stay in parity.
 */
export async function loadOwnerPackageReadme(input: {
	env: Env
	request: Request
	userId: string
	sourceId: string
}): Promise<OwnerPackageReadme> {
	let source: Awaited<ReturnType<typeof getEntitySourceById>> = null
	try {
		source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	} catch (error) {
		reportHandledError('load-owner-package-readme-source-read', error)
		return { content: null, commit: null }
	}
	if (!source || source.user_id !== input.userId) {
		return { content: null, commit: null }
	}
	const publishedCommit = source.published_commit?.trim() || null
	if (publishedCommit) {
		try {
			const loaded = await loadPackageSourceBySourceId({
				env: input.env,
				baseUrl: getAppBaseUrl({
					env: input.env,
					requestUrl: input.request.url,
				}),
				userId: input.userId,
				sourceId: input.sourceId,
			})
			const fromPublished = readmeFromFiles(loaded.files)
			return fromPublished
				? { content: fromPublished, commit: publishedCommit }
				: { content: null, commit: null }
		} catch (error) {
			reportHandledError('load-owner-package-readme-published-read', error)
			// Published snapshot unreadable — do not leak live HEAD to guests.
			return { content: null, commit: null }
		}
	}
	// Plain repos have no publish KV snapshot — Files already reads Artifacts HEAD.
	return loadOwnerPackageReadmeFromArtifactsHead({ ...input, source })
}

async function loadOwnerPackageReadmeFromArtifactsHead(input: {
	env: Env
	request: Request
	userId: string
	sourceId: string
	source: NonNullable<Awaited<ReturnType<typeof getEntitySourceById>>>
}): Promise<OwnerPackageReadme> {
	let trace: RepoReadTrace | undefined
	try {
		const { source } = input
		if (!source.repo_id || source.user_id !== input.userId) {
			return { content: null, commit: null }
		}
		const liveCommit = source.indexed_commit ?? source.published_commit ?? ''
		const resolved = await resolvePublicTreeCommit({
			env: input.env,
			request: input.request,
			sourceRepoId: source.repo_id,
			publishedCommit: source.published_commit ?? liveCommit,
			pinnedCommit: liveCommit,
			ref: '',
			allowNamedRefFallback: false,
		})
		if (!resolved?.commit) return { content: null, commit: null }
		trace = startRepoRead(input.request, source.user_id, 'repo_readme')
		const loaded = await loadPublicTreeFiles({
			trace,
			env: input.env,
			request: input.request,
			sourceId: source.id,
			sourceRepoId: source.repo_id,
			commit: resolved.commit,
			pinnedCommit: liveCommit,
		})
		let content: string | null
		if (loaded.found) {
			content = readmeFromFiles(loaded.files)
		} else {
			trace.phase('native')
			const native = await readNativeArtifactRootReadmeAtCommit({
				trace,
				env: input.env,
				repoId: source.repo_id,
				commit: resolved.commit,
			})
			if (native.kind === 'unavailable') {
				trace.phase('git')
				const tree = await readArtifactTreeAtCommit({
					trace,
					env: input.env,
					repoId: source.repo_id,
					commit: resolved.commit,
				})
				content = tree ? readmeFromFiles(tree) : null
			} else {
				content = native.kind === 'ok' ? native.content : null
			}
		}
		trace.finish(content === null ? 'missing' : 'file')
		return { content, commit: resolved.commit }
	} catch (error) {
		trace?.finish('error')
		reportHandledError('load-owner-package-readme-from-artifacts-head', error)
		return { content: null, commit: null }
	}
}

type PackageFileRawBytes = {
	kind: 'ok'
	bytes: Uint8Array
	filename: string
} & PackageFileRawType

export type PackageFileRawResult =
	| (PackageFileRawBytes & {
			isPrivate: boolean
			skillReadResource?: SkillReadResource | null
	  })
	| { kind: 'not-found' }
	| { kind: 'too-large' }

async function readPackageFileRawBytes(input: {
	trace?: RepoReadTrace
	env: Env
	files: Record<string, string>
	filePath: string
	sourceRepoId: string | null
	commit: string | null
}): Promise<
	PackageFileRawBytes | { kind: 'not-found' } | { kind: 'too-large' }
> {
	if (!Object.hasOwn(input.files, input.filePath)) {
		return { kind: 'not-found' }
	}
	const observation = getRequestContext()?.fileRequest
	let bytes: Uint8Array | null = null
	if (input.sourceRepoId && input.commit) {
		const read = observation?.rawRead(input.trace?.rawGitFetch)
		try {
			input.trace?.raw('artifact_file')
			bytes = await withDeadline(
				{
					label: 'artifacts.read_file_at_commit',
					timeoutMs: outboundTimeoutMs.git,
				},
				() =>
					readArtifactFileAtCommit({
						onGitFetch: read?.onGitFetch ?? input.trace?.rawGitFetch,
						env: input.env,
						repoId: input.sourceRepoId!,
						commit: input.commit!,
						filePath: input.filePath,
					}),
			)
		} catch (error) {
			input.trace?.error()
			reportHandledError('read-package-file-raw-bytes-artifact-read', error)
			bytes = null
		} finally {
			read?.close()
		}
	}
	const rawSource = bytes ? 'artifact_file' : 'tree_value'
	if (!bytes) {
		const snapshot = input.files[input.filePath]
		if (snapshot == null) return { kind: 'not-found' }
		input.trace?.raw('tree_value')
		bytes = snapshotStringToBytes(snapshot, input.filePath)
	}
	observation?.raw(rawSource, bytes.byteLength)
	if (bytes.byteLength > maxPackageFilePreviewBytes) {
		return { kind: 'too-large' }
	}
	return {
		kind: 'ok',
		bytes,
		...resolvePackageFileRawType({ path: input.filePath, bytes }),
		filename: safeContentDispositionFilename(input.filePath),
	}
}

export async function loadCommunityPackageFileRaw(input: {
	env: Env
	request: Request
	listingId: string
	selectedPath: string
	ref?: string
	allowNamedRefFallback?: boolean
}): Promise<PackageFileRawResult> {
	if (!input.selectedPath) return { kind: 'not-found' }
	const listing = await getCommunityListingById(input.env.APP_DB, {
		listingId: input.listingId,
		includeDelisted: false,
	})
	if (!listing) return { kind: 'not-found' }

	const treeRef = input.ref?.trim() ?? ''
	const tree = await loadCommunityListingPublicTree({
		env: input.env,
		request: input.request,
		listing,
		treeRef,
		allowNamedRefFallback: input.allowNamedRefFallback,
	})
	if (!tree) return { kind: 'not-found' }
	const { source, commit, loaded } = tree
	const raw = await readPackageFileRawBytes({
		env: input.env,
		files: loaded.files,
		filePath: input.selectedPath,
		sourceRepoId: source?.repo_id ?? null,
		commit,
	})
	if (raw.kind !== 'ok') return raw
	return { ...raw, isPrivate: commit !== listing.pinnedCommit }
}

async function loadAccountPackageFileRaw(input: {
	env: Env
	request: Request
	userId: string
	username: string
	packageId: string
	selectedPath: string
	ref?: string
}): Promise<PackageFileRawResult> {
	if (!input.selectedPath) return { kind: 'not-found' }
	const record = await getSavedPackageById(input.env.APP_DB, {
		userId: input.userId,
		packageId: input.packageId,
	})
	if (!record) return { kind: 'not-found' }

	const source = await getEntitySourceById(input.env.APP_DB, record.sourceId)
	const treeRef = input.ref?.trim() ?? ''
	const resolved = await resolvePublicTreeCommit({
		env: input.env,
		request: input.request,
		sourceRepoId: source?.repo_id ?? null,
		publishedCommit: source?.published_commit ?? '',
		pinnedCommit: source?.published_commit ?? '',
		ref: treeRef,
		allowNamedRefFallback: true,
	})
	if (!resolved) return { kind: 'not-found' }
	const observation = getRequestContext(input.request)?.fileRequest
	observation?.select('package', source?.user_id, !!resolved.namedRef)
	const loaded = await loadPublicTreeFiles({
		env: input.env,
		request: input.request,
		sourceId: record.sourceId,
		sourceRepoId: source?.repo_id ?? null,
		commit: resolved.commit,
		pinnedCommit: source?.published_commit ?? '',
		allowGitFallback: resolved.namedRef || isGitCommitSha(treeRef),
	})
	let files = loaded.files
	if (
		Object.keys(files).length === 0 &&
		(isDefaultTreeRef(treeRef, resolved.defaultBranch) ||
			resolved.commit === source?.published_commit)
	) {
		try {
			const recordHit = observation?.reader('package_source')
			const packageSource = await loadPackageSourceBySourceId({
				env: input.env,
				baseUrl: getAppBaseUrl({
					env: input.env,
					requestUrl: input.request.url,
				}),
				userId: input.userId,
				sourceId: record.sourceId,
			})
			recordHit?.()
			files = packageSource.files
		} catch (error) {
			reportHandledError('load-account-package-file-raw-source-read', error)
			files = {}
		}
	}
	const raw = await readPackageFileRawBytes({
		env: input.env,
		files,
		filePath: input.selectedPath,
		sourceRepoId: source?.repo_id ?? null,
		commit: resolved.commit,
	})
	if (raw.kind !== 'ok') return raw
	return {
		...raw,
		isPrivate: record.isPrivate,
		skillReadResource: await skillFileReadResource({
			packageId: record.id,
			packageName: record.name,
			packageOwnerId: record.userId,
			publishedCommit: resolved.commit,
			path: input.selectedPath,
			files,
		}),
	}
}

async function loadPlainRepoFileRaw(input: {
	env: Env
	request: Request
	ownerUserId: string
	repoId: string
	sourceId: string
	isPrivate: boolean
	viewerIsOwner: boolean
	selectedPath: string
	ref?: string
}): Promise<PackageFileRawResult> {
	if (!input.selectedPath) return { kind: 'not-found' }
	const source = input.sourceId
		? await getEntitySourceById(input.env.APP_DB, input.sourceId)
		: await getEntitySourceByEntity(input.env.APP_DB, {
				userId: ownerIdFromStored(input.ownerUserId),
				entityKind: 'repo',
				entityId: input.repoId,
			})
	if (!source?.repo_id) return { kind: 'not-found' }

	const liveCommit = source.indexed_commit ?? source.published_commit ?? ''
	const treeRef = input.ref?.trim() ?? ''
	const resolved = await resolvePublicTreeCommit({
		env: input.env,
		request: input.request,
		sourceRepoId: source.repo_id,
		publishedCommit: source.published_commit ?? liveCommit,
		pinnedCommit: liveCommit,
		ref: treeRef,
		allowNamedRefFallback: input.viewerIsOwner,
	})
	if (!resolved) return { kind: 'not-found' }
	const observation = getRequestContext(input.request)?.fileRequest
	observation?.select('plain', source.user_id, !!resolved.namedRef)
	const trace = startRepoRead(input.request, source.user_id, 'repo_raw')
	const loaded = await loadPublicTreeFiles({
		trace,
		env: input.env,
		request: input.request,
		sourceId: source.id,
		sourceRepoId: source.repo_id,
		commit: resolved.commit,
		pinnedCommit: liveCommit,
	})
	let files = loaded.files
	if (!loaded.found && resolved.commit) {
		try {
			const recordHit = observation?.reader('native')
			trace.phase('native')
			const nativeRaw = await readNativeArtifactRawFileAtCommit({
				trace,
				env: input.env,
				repoId: source.repo_id,
				commit: resolved.commit,
				filePath: input.selectedPath,
				maxBytes: maxPackageFilePreviewBytes,
			})
			if (nativeRaw.kind === 'ok') {
				recordHit?.()
				observation?.raw('native_blob', nativeRaw.bytes.byteLength)
				trace.raw('native_blob')
				trace.finish('file', nativeRaw.bytes.byteLength)
				return {
					kind: 'ok',
					bytes: nativeRaw.bytes,
					...resolvePackageFileRawType({
						path: input.selectedPath,
						bytes: nativeRaw.bytes,
					}),
					filename: safeContentDispositionFilename(input.selectedPath),
					isPrivate: input.isPrivate,
				}
			}
			if (nativeRaw.kind === 'too-large') {
				trace.finish('too_large')
				return { kind: 'too-large' }
			}
			if (nativeRaw.kind === 'not-found') {
				trace.finish('missing')
				return { kind: 'not-found' }
			}
		} catch (error) {
			trace.finish('error')
			reportHandledError('load-plain-repo-file-raw-artifact-tree-read', error)
			return { kind: 'not-found' }
		}
		// Only an unavailable native API or a non-canonical commit reaches Git.
		try {
			const recordHit = observation?.reader('git')
			trace.phase('git')
			const tree = await readArtifactTreeAtCommit({
				trace,
				env: input.env,
				repoId: source.repo_id,
				commit: resolved.commit,
			})
			if (tree) {
				recordHit?.()
				files = tree
			}
		} catch (error) {
			trace.error()
			reportHandledError('load-plain-repo-file-raw-artifact-tree-read', error)
			files = {}
		}
	}
	const raw = await readPackageFileRawBytes({
		trace,
		env: input.env,
		files,
		filePath: input.selectedPath,
		sourceRepoId: source.repo_id,
		commit: resolved.commit,
	})
	if (raw.kind !== 'ok') {
		trace.finish(raw.kind === 'too-large' ? 'too_large' : 'missing')
		return raw
	}
	trace.finish('file', raw.bytes.byteLength)
	return { ...raw, isPrivate: input.isPrivate }
}

export async function loadAccessiblePackageFileRaw(input: {
	env: Env
	request: Request
	username: string
	kodyId: string
	selectedPath: string
	ref?: string
	/** See `loadPackagePage`; omit to use the session cookie. */
	viewer?: McpUserContext | null
	viewerToken?: PackageSourceViewerToken
}): Promise<PackageFileRawResult> {
	const page = await loadPackagePage({
		env: input.env,
		request: input.request,
		username: input.username,
		kodyId: input.kodyId,
		viewer: input.viewer,
		viewerToken: input.viewerToken,
	})
	// Same gate as `loadAccessiblePackageFilesData`. Every denial, including
	// "sign in to see this unlisted package", is a 404 so raw URLs never
	// confirm a package exists.
	if (page.kind !== 'page') return { kind: 'not-found' }

	if (page.listing?.listing) {
		const raw = await loadCommunityPackageFileRaw({
			env: input.env,
			request: input.request,
			listingId: page.listing.listing.id,
			selectedPath: input.selectedPath,
			ref: input.ref,
			allowNamedRefFallback: page.viewerIsOwner,
		})
		if (
			raw.kind !== 'ok' ||
			!page.ownerPackage ||
			!input.selectedPath.startsWith('skills/')
		)
			return raw
		const data = await loadCommunityPackageFilesData({
			env: input.env,
			request: input.request,
			listingId: page.listing.listing.id,
			selectedPath: input.selectedPath,
			ref: input.ref,
			allowNamedRefFallback: page.viewerIsOwner,
		})
		if (!data) return raw
		const files = Object.fromEntries(data.paths.map((path) => [path, '']))
		files[input.selectedPath] = data.content ?? ''
		const resource = await skillFileReadResource({
			packageId: page.ownerPackage.id,
			packageName: `@${page.username}/${page.kodyId}`,
			packageOwnerId: page.ownerUserId,
			publishedCommit: data.viewedCommit ?? null,
			files,
			path: input.selectedPath,
		})
		if (resource)
			resource.digest = `sha256:${Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(raw.bytes))), (byte) => byte.toString(16).padStart(2, '0')).join('')}`
		return { ...raw, skillReadResource: resource }
	}

	if (!page.ownerPackage) return { kind: 'not-found' }

	if (!page.hasPackage) {
		return loadPlainRepoFileRaw({
			env: input.env,
			request: input.request,
			ownerUserId: page.ownerUserId,
			repoId: page.ownerPackage.id,
			sourceId: page.ownerPackage.sourceId,
			isPrivate: page.ownerPackage.isPrivate,
			selectedPath: input.selectedPath,
			ref: input.ref,
			viewerIsOwner: page.viewerIsOwner,
		})
	}

	if (!page.viewerIsOwner) return { kind: 'not-found' }
	return loadAccountPackageFileRaw({
		env: input.env,
		request: input.request,
		userId: page.ownerUserId,
		username: page.username,
		packageId: page.ownerPackage.id,
		selectedPath: input.selectedPath,
		ref: input.ref,
	})
}
