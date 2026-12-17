import { ifNoneMatchMatches } from '@kody-internal/shared/if-none-match.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { toServingSourceView } from '#worker/repo/serving-commit.ts'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import {
	getPackageAppAssetsDeclaration,
	getPackageAppClientEntryPath,
	parseAuthoredPackageJson,
} from '#worker/package-registry/manifest.ts'
import {
	createPublishedPackageCacheKey,
	createPublishedPackagePromiseCache,
} from '#worker/package-registry/published-package-cache.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { repoRelativeSourceFiles } from '#worker/repo/published-source-files.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import { buildKodyAppClientBundle } from './module-graph-client-bundle.ts'
import { markPublicImmutablePackageAppAsset } from './package-app-cache-headers.ts'
import {
	packageAssetBlobKey,
	readPackageAssetManifest,
	readPackageAssetReleases,
	type PackageAssetRelease,
} from './package-app-asset-store.ts'
import {
	publicImmutableAssetCacheControl,
	serveCachedImmutablePackageAppAsset,
} from './package-app-immutable-asset-cache.ts'
import { listPreviouslyServedPackageAppCommits } from './package-app-served-commits.ts'
import {
	packageAppClientModuleNamePattern,
	packageAppVersionAssetName,
} from './package-app-client-module-name.ts'
import {
	inferPackageAppAssetContentType,
	resolvePackageAppAssetSourcePath,
} from './package-app-assets-directory.ts'
import {
	isPublishedBundleArtifactCurrentForCommit,
	loadPublishedBundleArtifactByIdentity,
	persistPublishedBundleArtifact,
} from './published-bundle-artifacts.ts'
import { assertPublishedSourceCanRebuildWithoutInstallingDeps } from './published-source-dependencies.ts'
import { readPublishedSourceSnapshot } from './published-runtime-artifacts.ts'
import { loadPackageWasmDeniedSha256s } from './package-wasm-denylist.ts'
import {
	bundledWasmModulePath,
	clientWasmAssetDirectory,
} from '@kody-internal/shared/wasm-bundle-plugin.ts'

/**
 * Platform-served static surface of a hosted package app.
 *
 * Everything under `<appBasePath>/_assets/` is answered here before the
 * author's fetch handler runs:
 *
 * - `client.<hash>.js` — the browser ESM built from `kody.app.client`,
 *   served with immutable caching because the hash is in the URL. Only the
 *   current artifact's exact name matches; anything else falls through.
 * - `wasm/<sha256>.wasm` — a WebAssembly file the client imports with
 *   `?url`, served from the current artifact with the same immutable
 *   caching; the hash is the ETag.
 * - `__version.json` — the current `clientModuleUrl`, `assetBasePath`, and
 *   published commit, never cached, so a service worker or page script can
 *   discover the fingerprinted URL instead of hardcoding a hash.
 * - any other path — a file from the `kody.app.assets` directory, read from
 *   the published source snapshot and served as-is.
 */

const packageAppAssetsPathSegment = '_assets'
const packageAppAssetsPathPrefix = `/${packageAppAssetsPathSegment}/`
// `private`: the owner's session gates these responses, so a shared cache in
// front of the Worker must never answer for another visitor. Browsers still
// cache them, and the content hash keeps the client module immutable.
const clientModuleCacheControl = 'private, max-age=31536000, immutable'
const staticAssetCacheControl = 'private, max-age=300'
const versionAssetCacheControl = 'private, no-cache'
const clientWasmAssetPattern = new RegExp(
	`^${clientWasmAssetDirectory}/([0-9a-f]{64})\\.wasm$`,
)

export type PackageAppClientArtifact = {
	mainModule: string
	modules: WorkerLoaderModules
}

type PackageAppAssetSavedPackage = {
	id: string
	kodyId: string
	sourceId: string
	publishedCommit: string | null
	manifestPath: string
	sourceRoot: string
	assetReleases?: string | null
}

const packageAppClientArtifactCache =
	createPublishedPackagePromiseCache<PackageAppClientArtifact | null>()

/**
 * `/_assets/<relative>` → `<relative>` (percent-decoded), or `null` when the
 * request is not under the platform asset prefix.
 */
export function parsePackageAppAssetRequestPath(restPath: string) {
	if (!restPath.startsWith(packageAppAssetsPathPrefix)) return null
	const encoded = restPath.slice(packageAppAssetsPathPrefix.length)
	if (!encoded) return null
	try {
		return decodeURIComponent(encoded)
	} catch {
		return null
	}
}

export function buildPackageAppAssetBasePath(appBasePath: string) {
	return `${appBasePath.replace(/\/+$/, '')}/${packageAppAssetsPathSegment}`
}

export function buildPackageAppClientModuleUrl(input: {
	hostedUrl: string
	mainModule: string
}) {
	return `${buildPackageAppAssetBasePath(input.hostedUrl)}/${input.mainModule}`
}

/**
 * Always a fresh D1 read: the caller's source row may come from the
 * freshness-cached invoke contract and trail a republish, and a rebuilt
 * artifact must be persisted under the commit actually being built.
 */
async function loadFreshPersistablePackageSource(input: {
	env: Env
	userId: string
	sourceId: string
}) {
	const source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	if (!source || source.user_id !== input.userId) {
		// oxlint-disable-next-line kody-custom/no-bare-not-found-error -- the id comes from a stored row, not from the caller
		throw new Error(`Saved package source "${input.sourceId}" was not found.`)
	}
	return toServingSourceView(source)
}

/**
 * The client entry as declared by the source files being built, not by a
 * possibly stale cached manifest. `null` when the current source declares no
 * `kody.app.client` (for example a republish that removed it).
 */
function resolveClientEntryFromSourceFiles(input: {
	sourceFiles: Record<string, string>
	manifestPath: string
}) {
	const manifestContent =
		input.sourceFiles[input.manifestPath] ?? input.sourceFiles['package.json']
	if (!manifestContent) {
		throw new Error('Saved package is missing package.json.')
	}
	return getPackageAppClientEntryPath(
		parseAuthoredPackageJson({
			content: manifestContent,
			manifestPath: input.manifestPath,
			mode: 'published',
		}),
	)
}

async function loadSourceFilesOrThrow(input: {
	sourceFiles?: Record<string, string>
	loadSourceFiles?: () => Promise<Record<string, string>>
}) {
	if (input.sourceFiles) return input.sourceFiles
	if (!input.loadSourceFiles) {
		throw new Error(
			'Saved package source files are required to build the app client bundle.',
		)
	}
	return await input.loadSourceFiles()
}

async function resolvePackageAppClientArtifactUncached(input: {
	env: Env
	userId: string
	clientEntry: string
	savedPackage: PackageAppAssetSavedPackage
	loadSourceFiles?: () => Promise<Record<string, string>>
	sourceFiles?: Record<string, string>
}): Promise<PackageAppClientArtifact | null> {
	if (input.savedPackage.publishedCommit) {
		const loaded = await loadPublishedBundleArtifactByIdentity({
			env: input.env,
			userId: input.userId,
			sourceId: input.savedPackage.sourceId,
			kind: 'app-client',
			artifactName: null,
			entryPoint: input.clientEntry,
			commit: input.savedPackage.publishedCommit,
		})
		if (
			loaded?.artifact &&
			isPublishedBundleArtifactCurrentForCommit({
				artifact: loaded.artifact,
				rowPublishedCommit: loaded.row?.publishedCommit,
				currentPublishedCommit: input.savedPackage.publishedCommit,
			})
		) {
			return {
				mainModule: loaded.artifact.mainModule,
				modules: loaded.artifact.modules,
			}
		}
	}
	// Publish normally persists this artifact; a miss means a rebuild was
	// interrupted (or the manifest is fresher than the artifact row), so
	// repair it the way the Worker bundle does: from the current source
	// files, with the entry re-derived from those files.
	const sourceFiles = await loadSourceFilesOrThrow(input)
	const rebuildEntry = resolveClientEntryFromSourceFiles({
		sourceFiles,
		manifestPath: input.savedPackage.manifestPath,
	})
	if (!rebuildEntry) return null
	assertPublishedSourceCanRebuildWithoutInstallingDeps({
		sourceFiles,
		bundleLabel: `Saved package app client "${input.savedPackage.kodyId}"`,
	})
	const compiled = await buildKodyAppClientBundle({
		env: input.env,
		sourceFiles,
		entryPoint: rebuildEntry,
	})
	if (input.savedPackage.publishedCommit) {
		const persistableSource = await loadFreshPersistablePackageSource({
			env: input.env,
			userId: input.userId,
			sourceId: input.savedPackage.sourceId,
		})
		await persistPublishedBundleArtifact({
			env: input.env,
			userId: input.userId,
			source: persistableSource,
			kind: 'app-client',
			artifactName: null,
			entryPoint: rebuildEntry,
			mainModule: compiled.mainModule,
			modules: compiled.modules,
			dependencies: compiled.dependencies,
			dynamicDependencies: compiled.dynamicDependencies,
			packageContext: {
				packageId: input.savedPackage.id,
				kodyId: input.savedPackage.kodyId,
				sourceId: input.savedPackage.sourceId,
			},
		})
	}
	return { mainModule: compiled.mainModule, modules: compiled.modules }
}

/**
 * The published browser bundle for `kody.app.client`, or `null` when the
 * manifest declares no client. Cached per (user, source, commit) so warm
 * serves and worker-option builds share one KV read.
 */
export async function resolvePackageAppClientArtifact(input: {
	env: Env
	userId: string
	manifest: AuthoredPackageJson
	savedPackage: PackageAppAssetSavedPackage
	loadSourceFiles?: () => Promise<Record<string, string>>
	sourceFiles?: Record<string, string>
}): Promise<PackageAppClientArtifact | null> {
	const clientEntry = getPackageAppClientEntryPath(input.manifest)
	if (!clientEntry) return null
	const cacheKey = createPublishedPackageCacheKey({
		userId: input.userId,
		source: {
			id: input.savedPackage.sourceId,
			published_commit: input.savedPackage.publishedCommit,
			manifest_path: input.savedPackage.manifestPath,
			source_root: input.savedPackage.sourceRoot,
		},
		entryPoint: `app-client:${clientEntry}`,
	})
	const create = () =>
		resolvePackageAppClientArtifactUncached({ ...input, clientEntry })
	if (!cacheKey) return await create()
	return await packageAppClientArtifactCache.getOrCreate({ cacheKey, create })
}

function methodNotAllowed() {
	return new Response('Method not allowed', {
		status: 405,
		headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' },
	})
}

function assetNotFound() {
	return new Response('Not found', {
		status: 404,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
		},
	})
}

function createAssetResponse(input: {
	request: Request
	body: Uint8Array | string | { stream: ReadableStream | null; size: number }
	status?: number
	contentType: string
	cacheControl: string
	etag: string | null
	extraHeaders?: Record<string, string>
}) {
	const headers = new Headers({
		'Cache-Control': input.cacheControl,
		'Content-Type': input.contentType,
		'X-Content-Type-Options': 'nosniff',
		...input.extraHeaders,
	})
	if (input.etag) {
		headers.set('ETag', input.etag)
		if (
			ifNoneMatchMatches(input.request.headers.get('If-None-Match'), input.etag)
		) {
			return new Response(null, { status: 304, headers })
		}
	}
	if (typeof input.body === 'object' && 'stream' in input.body) {
		headers.set('Content-Length', String(input.body.size))
		return new Response(
			input.request.method === 'HEAD' ? null : input.body.stream,
			{ status: input.status ?? 200, headers },
		)
	}
	// Both producers allocate a fresh ArrayBuffer-backed view, so this is a
	// type narrowing, not a copy of a possibly multi-megabyte asset.
	const bytes = (
		typeof input.body === 'string'
			? new TextEncoder().encode(input.body)
			: input.body
	) as Uint8Array<ArrayBuffer>
	headers.set('Content-Length', String(bytes.byteLength))
	return new Response(input.request.method === 'HEAD' ? null : bytes, {
		status: 200,
		headers,
	})
}

function readModuleSource(module: WorkerLoaderModules[string] | undefined) {
	if (typeof module === 'string') return module
	if (typeof module?.js === 'string') return module.js
	return null
}

function matchesImmutableAssetPrefix(
	path: string,
	prefixes: ReadonlyArray<string>,
) {
	return prefixes.some((prefix) => path.startsWith(`${prefix}/`))
}

function fingerprintedAsset(path: string, prefixes: ReadonlyArray<string>) {
	return (
		matchesImmutableAssetPrefix(path, prefixes) ||
		/(?:^|[._/-])[0-9a-f]{8,}(?:[._/-]|$)/i.test(path)
	)
}

async function getUploadedPackageAppAsset(
	env: Env,
	packageId: string,
	release: PackageAssetRelease,
	path: string,
) {
	const manifest = await readPackageAssetManifest(env, packageId, release.hash)
	const file = manifest?.files.find((file) => file.path === path)
	return file
		? { ...file, key: packageAssetBlobKey(packageId, file.sha256) }
		: null
}

function packageAssetRange(header: string, size: number) {
	const match = /^bytes=(\d*)-(\d*)$/i.exec(header)
	if (!match || (!match[1] && !match[2])) return null
	const start = match[1]
		? Number(match[1])
		: Math.max(0, size - Number(match[2]))
	const end =
		match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
	return start <= end && start < size
		? { offset: start, length: end - start + 1 }
		: null
}

async function findPreviouslyServedAsset(input: {
	env: Env
	userId: string
	packageId: string
	sourceId: string
	publishedCommit: string
	relativePath: string
	publicHistoryOnly: boolean
	assetHistory?: Array<PackageAssetRelease>
}): Promise<
	| ({
			path: string
			commit: string | null
	  } & (
			| { content: string }
			| {
					uploaded: NonNullable<
						Awaited<ReturnType<typeof getUploadedPackageAppAsset>>
					>
			  }
	  ))
	| null
> {
	if (!input.publicHistoryOnly) {
		for (const release of input.assetHistory ?? []) {
			const uploaded = await getUploadedPackageAppAsset(
				input.env,
				input.packageId,
				release,
				input.relativePath,
			)
			if (uploaded)
				return { path: uploaded.path, uploaded, commit: release.commit }
		}
	}
	const commits = await listPreviouslyServedPackageAppCommits(
		input.env.APP_DB,
		{
			packageId: input.packageId,
			ownerUserId: input.userId,
			currentCommit: input.publishedCommit,
			publicOnly: input.publicHistoryOnly,
		},
	)
	for (const commit of commits) {
		const snapshot = await readPublishedSourceSnapshot({
			env: input.env,
			sourceId: input.sourceId,
			publishedCommit: commit,
		})
		if (!snapshot) continue
		if (
			snapshot.entityKind !== 'package' ||
			snapshot.entityId !== input.packageId
		)
			continue
		const files = repoRelativeSourceFiles({
			source: {
				manifest_path: snapshot.manifestPath,
				source_root: snapshot.sourceRoot,
			},
			files: snapshot.files,
		})
		const content = files[snapshot.manifestPath]
		if (!content) continue
		const manifest = parseAuthoredPackageJson({
			content,
			manifestPath: snapshot.manifestPath,
			mode: 'published',
		})
		const assets = getPackageAppAssetsDeclaration(manifest)
		if (
			!assets ||
			!matchesImmutableAssetPrefix(input.relativePath, assets.immutablePrefixes)
		)
			continue
		const path = resolvePackageAppAssetSourcePath({
			assetsDirectory: assets.directory,
			relativePath: input.relativePath,
			sourceRoot: snapshot.sourceRoot,
		})
		if (!path) continue
		const bytes = files[path]
		if (bytes != null) return { path, content: bytes, commit }
	}
	return null
}

/**
 * Answer one `/_assets/<relativePath>` request for the owner's hosted app.
 * The caller has already authenticated the owner and resolved the saved
 * package; this only decides between the client bundle, a static asset, and
 * 404.
 */
export async function servePackageAppAssetRequest(input: {
	request: Request
	env: Env
	userId: string
	manifest: AuthoredPackageJson
	savedPackage: PackageAppAssetSavedPackage
	loadSourceFiles: () => Promise<Record<string, string>>
	publicHistoryOnly: boolean
	publicImmutableAssets: boolean
	sealedClient?: { artifact: PackageAppClientArtifact | null }
	relativePath: string
	/**
	 * Origin-relative app mount (`/<kodyId>` on a subdomain). A
	 * service worker script served from the assets directory may claim
	 * `<appBasePath>/` as its scope, so pages under the mount (not just
	 * `/_assets/`) are controllable.
	 */
	appBasePath: string
	/** Public mount URL (`<origin><appBasePath>`), for absolute URLs in JSON. */
	hostedUrl: string
}) {
	if (input.request.method !== 'GET' && input.request.method !== 'HEAD') {
		return methodNotAllowed()
	}
	const loadClient = () =>
		input.sealedClient
			? Promise.resolve(input.sealedClient.artifact)
			: resolvePackageAppClientArtifact(input)
	if (input.relativePath === packageAppVersionAssetName) {
		const artifact = await loadClient()
		const clientModuleUrl = artifact
			? buildPackageAppClientModuleUrl({
					hostedUrl: input.hostedUrl,
					mainModule: artifact.mainModule,
				})
			: null
		const publishedCommit = input.savedPackage.publishedCommit
		return createAssetResponse({
			request: input.request,
			body: JSON.stringify({
				clientModuleUrl,
				assetBasePath: buildPackageAppAssetBasePath(input.appBasePath),
				publishedCommit,
			}),
			contentType: 'application/json; charset=utf-8',
			cacheControl: versionAssetCacheControl,
			etag: publishedCommit
				? `"${publishedCommit}:${artifact?.mainModule ?? 'no-client'}"`
				: null,
		})
	}
	const clientWasmSha256 = clientWasmAssetPattern.exec(input.relativePath)?.[1]
	if (getPackageAppClientEntryPath(input.manifest) && clientWasmSha256) {
		const artifact = await loadClient()
		const module = artifact?.modules[bundledWasmModulePath(clientWasmSha256)]
		if (typeof module === 'object' && module.wasm !== undefined) {
			const denied = await loadPackageWasmDeniedSha256s(input.env)
			if (denied.has(clientWasmSha256)) return assetNotFound()
			return createAssetResponse({
				request: input.request,
				body: new Uint8Array(module.wasm),
				contentType: 'application/wasm',
				cacheControl: clientModuleCacheControl,
				etag: `"${clientWasmSha256}"`,
			})
		}
		// Not in the current publish: fall through like a stale client hash.
	}
	if (
		getPackageAppClientEntryPath(input.manifest) &&
		packageAppClientModuleNamePattern.test(input.relativePath)
	) {
		const artifact = await loadClient()
		const source = artifact
			? readModuleSource(artifact.modules[artifact.mainModule])
			: null
		if (
			artifact &&
			source != null &&
			input.relativePath === artifact.mainModule
		) {
			return createAssetResponse({
				request: input.request,
				body: source,
				contentType: 'text/javascript; charset=utf-8',
				cacheControl: clientModuleCacheControl,
				etag: `"${artifact.mainModule}"`,
			})
		}
		// A hash from an earlier publish never gets a wrong module: fall
		// through to the assets directory, which normally 404s, so the page
		// re-reads packageContext.clientModuleUrl.
	}
	const assets = getPackageAppAssetsDeclaration(input.manifest)
	if (!assets) return assetNotFound()
	const sourcePath = resolvePackageAppAssetSourcePath({
		assetsDirectory: assets.directory,
		relativePath: input.relativePath,
		sourceRoot: input.savedPackage.sourceRoot,
	})
	if (!sourcePath) return assetNotFound()
	const publishedCommit = input.savedPackage.publishedCommit
	const releases = readPackageAssetReleases({
		package_asset_releases: input.savedPackage.assetReleases,
	})
	const release =
		!input.sealedClient && releases.serving?.commit === publishedCommit
			? releases.serving
			: null
	const immutable = (
		release ? fingerprintedAsset : matchesImmutableAssetPrefix
	)(input.relativePath, assets.immutablePrefixes)
	const publicAsset =
		!release &&
		immutable &&
		input.publicImmutableAssets &&
		publishedCommit !== null
	const serve = async () => {
		let asset: Awaited<ReturnType<typeof findPreviouslyServedAsset>> = null
		if (release) {
			const uploaded = await getUploadedPackageAppAsset(
				input.env,
				input.savedPackage.id,
				release,
				input.relativePath,
			)
			if (uploaded)
				asset = { path: sourcePath, uploaded, commit: publishedCommit }
		} else {
			const currentContent = (await input.loadSourceFiles())[sourcePath]
			if (currentContent != null) {
				asset = {
					path: sourcePath,
					content: currentContent,
					commit: publishedCommit,
				}
			}
		}
		if (
			!asset &&
			(immutable ||
				(releases.history?.length &&
					fingerprintedAsset(input.relativePath, assets.immutablePrefixes))) &&
			publishedCommit &&
			!input.sealedClient
		) {
			asset = await findPreviouslyServedAsset({
				...input,
				packageId: input.savedPackage.id,
				sourceId: input.savedPackage.sourceId,
				publishedCommit,
				assetHistory: releases.history,
			})
		}
		if (!asset) return assetNotFound()
		const responsePublic = publicAsset && !('uploaded' in asset)
		const contentType =
			'uploaded' in asset
				? asset.uploaded.contentType
				: inferPackageAppAssetContentType(asset.path)
		const etag = asset.commit
			? `"${asset.commit}:${'uploaded' in asset ? asset.uploaded.sha256 : asset.path.replaceAll('"', '_')}"`
			: null
		let body: Parameters<typeof createAssetResponse>[0]['body']
		let status: number | undefined
		const extraHeaders: Record<string, string> = {}
		if ('uploaded' in asset) {
			const { REPO_SESSION_BLOBS: bucket } = input.env
			const { key, size } = asset.uploaded
			extraHeaders['Accept-Ranges'] = 'bytes'
			if (
				input.request.method === 'HEAD' ||
				(etag &&
					ifNoneMatchMatches(input.request.headers.get('If-None-Match'), etag))
			) {
				const object = await withDeadline(
					{
						label: 'package_app_assets.head_served_blob',
						timeoutMs: outboundTimeoutMs.r2,
					},
					() => bucket.head(key),
				)
				if (object?.size !== size) return assetNotFound()
				body = { stream: null, size }
			} else {
				const rangeHeader = input.request.headers.get('Range')
				const ifRange = input.request.headers.get('If-Range')
				const useRange = rangeHeader && (!ifRange || ifRange === etag)
				const range = useRange ? packageAssetRange(rangeHeader, size) : null
				if (useRange && !range)
					return new Response(null, {
						status: 416,
						headers: {
							'Content-Range': `bytes */${size}`,
							'Cache-Control': 'no-store',
							...extraHeaders,
						},
					})
				const object = await withDeadline(
					{
						label: 'package_app_assets.get_served_blob',
						timeoutMs: outboundTimeoutMs.r2,
					},
					() => bucket.get(key, range ? { range } : undefined),
				)
				if (object?.size !== size) return assetNotFound()
				body = { stream: object.body, size: range?.length ?? size }
				if (range) {
					status = 206
					extraHeaders['Content-Range'] =
						`bytes ${range.offset}-${range.offset + range.length - 1}/${size}`
				}
			}
		} else {
			body = snapshotStringToBytes(asset.content, asset.path)
		}
		const response = createAssetResponse({
			request: input.request,
			body,
			contentType,
			status,
			extraHeaders: {
				...extraHeaders,
				...(contentType.startsWith('text/javascript')
					? {
							// Keep script scope inside this app, not a sibling mount.
							'Service-Worker-Allowed': `${input.appBasePath.replace(/\/+$/, '')}/`,
						}
					: {}),
			},
			cacheControl: !publishedCommit
				? 'no-store'
				: responsePublic
					? publicImmutableAssetCacheControl
					: immutable ||
						  ('uploaded' in asset &&
								fingerprintedAsset(
									input.relativePath,
									assets.immutablePrefixes,
								))
						? clientModuleCacheControl
						: staticAssetCacheControl,
			etag,
		})
		return responsePublic
			? markPublicImmutablePackageAppAsset(response)
			: response
	}
	if (!publicAsset) return serve()
	return serveCachedImmutablePackageAppAsset({
		request: input.request,
		servingVersion: `v2:${input.savedPackage.sourceId}:${publishedCommit}`,
		shouldStore: (response) => {
			const etag = response.headers.get('ETag')
			return etag === `"${publishedCommit}:${sourcePath.replaceAll('"', '_')}"`
		},
		serve,
	})
}
