import {
	resolveAssetByteRange,
	serveExternalAsset,
} from './package-app-external-assets.ts'
import { ifNoneMatchMatches } from '@kody-internal/shared/if-none-match.ts'
import { toServingSourceView } from '#worker/repo/serving-commit.ts'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import {
	getPackageAppAssetsDeclaration,
	getPackageAppArtifactName,
	getPackageAppClientEntryPath,
	selectPackageApp,
	parseAuthoredPackageJson,
} from '#worker/package-registry/manifest.ts'
import {
	createPublishedPackageCacheKey,
	createPublishedPackagePromiseCache,
	PromiseLruCache,
} from '#worker/package-registry/published-package-cache.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import { repoRelativeSourceFiles } from '#worker/repo/published-source-files.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import { buildKodyAppClientBundle } from './module-graph-client-bundle.ts'
import { markPublicImmutablePackageAppAsset } from './package-app-cache-headers.ts'
import {
	publicImmutableAssetCacheControl,
	serveCachedImmutablePackageAppAsset,
} from './package-app-immutable-asset-cache.ts'
import { listPreviouslyServedPackageAppCommits } from './package-app-served-commits.ts'
import {
	packageAppClientModuleNamePattern,
	packageAppVersionAssetName,
} from '@kody-internal/shared/package-app-client-module-name.ts'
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
	assetsDigest?: string | null
	id: string
	kodyId: string
	sourceId: string
	publishedCommit: string | null
	manifestPath: string
	sourceRoot: string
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
	appId: string | null
}) {
	const manifestContent =
		input.sourceFiles[input.manifestPath] ?? input.sourceFiles['package.json']
	if (!manifestContent) {
		throw new Error('Saved package is missing package.json.')
	}
	const app = selectPackageApp(
		parseAuthoredPackageJson({
			content: manifestContent,
			manifestPath: input.manifestPath,
			mode: 'published',
		}),
		input.appId,
	)
	return app ? getPackageAppClientEntryPath(app) : null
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
	/** Null for the primary app, else the app id. */
	artifactName: string | null
	appId: string | null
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
			artifactName: input.artifactName,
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
		appId: input.appId,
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
		// A warm app pinned to an older commit can rebuild that commit's
		// client; it must not be stored as the newer release's artifact.
		if (
			persistableSource.published_commit !== input.savedPackage.publishedCommit
		)
			return { mainModule: compiled.mainModule, modules: compiled.modules }
		await persistPublishedBundleArtifact({
			env: input.env,
			userId: input.userId,
			source: persistableSource,
			kind: 'app-client',
			artifactName: input.artifactName,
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
	const artifactName = getPackageAppArtifactName(input.manifest)
	const cacheKey = createPublishedPackageCacheKey({
		userId: input.userId,
		source: {
			id: input.savedPackage.sourceId,
			published_commit: input.savedPackage.publishedCommit,
			manifest_path: input.savedPackage.manifestPath,
			source_root: input.savedPackage.sourceRoot,
		},
		entryPoint: artifactName
			? `app-client:${artifactName}:${clientEntry}`
			: `app-client:${clientEntry}`,
	})
	const create = () =>
		resolvePackageAppClientArtifactUncached({
			...input,
			clientEntry,
			artifactName,
			appId: input.manifest.kody.appId ?? null,
		})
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
	body: Uint8Array | string
	contentType: string
	cacheControl: string
	etag: string | null
	extraHeaders?: Record<string, string>
}) {
	const headers = new Headers({
		'Cache-Control': input.cacheControl,
		'Content-Type': input.contentType,
		'X-Content-Type-Options': 'nosniff',
		'Accept-Ranges': 'bytes',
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
	// Both producers allocate a fresh ArrayBuffer-backed view, so this is a
	// type narrowing, not a copy of a possibly multi-megabyte asset.
	const bytes = (
		typeof input.body === 'string'
			? new TextEncoder().encode(input.body)
			: input.body
	) as Uint8Array<ArrayBuffer>
	const resolved = resolveAssetByteRange({
		request: input.request,
		size: bytes.byteLength,
		etag: input.etag,
	})
	if (resolved.kind === 'unsatisfiable') {
		headers.set('Content-Range', resolved.contentRange)
		return new Response(null, { status: 416, headers })
	}
	if (resolved.kind === 'partial') {
		headers.set('Content-Range', resolved.contentRange)
		headers.set('Content-Length', String(resolved.length))
		return new Response(
			bytes.subarray(resolved.offset, resolved.offset + resolved.length),
			{
				status: 206,
				headers,
			},
		)
	}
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

async function findPreviouslyServedAsset(input: {
	env: Env
	userId: string
	packageId: string
	sourceId: string
	publishedCommit: string
	relativePath: string
	publicHistoryOnly: boolean
}) {
	const commits = await listPreviouslyServedPackageAppCommits(
		input.env.APP_DB,
		{
			packageId: input.packageId,
			ownerUserId: input.userId,
			currentCommit: input.publishedCommit,
			publicOnly: input.publicHistoryOnly,
			sourceId: input.sourceId,
		},
	)
	for (const { publishedCommit, publication } of commits) {
		const snapshot = await readPublishedSourceSnapshot({
			env: input.env,
			sourceId: input.sourceId,
			publishedCommit,
			publication,
		})
		if (
			snapshot?.entityKind !== 'package' ||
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
		const assets = getPackageAppAssetsDeclaration(
			parseAuthoredPackageJson({
				content,
				manifestPath: snapshot.manifestPath,
				mode: 'published',
			}),
		)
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
		if (bytes != null) return { path, content: bytes, commit: publishedCommit }
	}
	return null
}

/**
 * Positive live-audience checks, per isolate. Every anonymous `/_assets`
 * read used to run this four-table join on APP_DB, so a burst of public
 * page loads became a burst of D1 reads. A confirmed release is trusted for
 * the same 15 s freshness tier the admission, slug and approval caches use;
 * a denial is never cached. Concurrent reads of one release share a single
 * query, so a burst on a cold isolate costs one read, and no older answer
 * can land after a newer one. While D1 cannot answer (overload), a release
 * confirmed in the last 10 minutes keeps serving instead of a 5xx; a denial
 * clears that confirmation.
 */
const assetAudienceFreshMs = 15_000
const assetAudienceStaleIfErrorMs = 10 * 60_000
const assetAudienceMaxEntries = 2_000
const assetAudienceConfirmedAt = new Map<string, number>()
// In-flight reads only; settled answers live in `assetAudienceConfirmedAt`.
const assetAudienceReads = isolateCollection(
	new PromiseLruCache<AssetAudience>({
		retainSettled: false,
		limit: assetAudienceMaxEntries,
		// Joiners share the owner's answer, including its overload error. A
		// slow owner is never taken over; only an ended owner request hands
		// the read to a new one.
		inFlightWaitMs: Number.POSITIVE_INFINITY,
		retryInFlightRejection: 'ended-request',
	}),
)
/**
 * The newest read per release. A read that was handed over may still finish
 * later; only the newest one may record a confirmation, so a stale success
 * cannot restore access after a newer read saw a denial.
 */
const assetAudienceNewestRead = new Map<string, symbol>()

/**
 * `stale`: D1 could not answer and an earlier confirmation is reused. The
 * asset still serves, but never with a long-lived public cache policy that
 * would outlast a withdrawal.
 */
type AssetAudience = 'current' | 'stale' | 'denied'

async function isCurrentPublicAssetRelease(input: {
	db: D1Database
	packageId: string
	ownerId: string
	sourceId: string
	publishedCommit: string | null
	digest: string
}): Promise<AssetAudience> {
	const key = [
		input.packageId,
		input.ownerId,
		input.sourceId,
		input.publishedCommit ?? '',
		input.digest,
	].join('\n')
	const confirmedAt = assetAudienceConfirmedAt.get(key)
	if (
		confirmedAt !== undefined &&
		Date.now() - confirmedAt < assetAudienceFreshMs
	)
		return 'current'
	return await assetAudienceReads.getOrCreate({
		cacheKey: key,
		create: () => readAssetAudience(input, key),
	})
}

async function readAssetAudience(
	input: Parameters<typeof isCurrentPublicAssetRelease>[0],
	key: string,
): Promise<AssetAudience> {
	const startedAt = Date.now()
	const read = Symbol('asset-audience-read')
	assetAudienceNewestRead.set(key, read)
	const isNewest = () => assetAudienceNewestRead.get(key) === read
	let current: unknown
	try {
		current = await input.db
			.prepare(
				`
 SELECT 1 FROM saved_packages p
 JOIN entity_sources s ON s.id=p.source_id AND s.entity_id=p.id AND s.user_id=p.user_id
 JOIN package_capability_approvals a ON a.package_id=p.id AND a.owner_user_id=p.user_id AND a.published_commit=s.serving_commit
 WHERE p.id=? AND p.user_id=? AND p.source_id=? AND p.deleted_at IS NULL
 AND p.is_internet_visible=1 AND p.has_app=1 AND s.deleted_at IS NULL AND s.entity_kind='package'
 AND s.serving_commit=? AND s.assets_manifest_digest=?`,
			)
			.bind(
				input.packageId,
				input.ownerId,
				input.sourceId,
				input.publishedCommit,
				input.digest,
			)
			.first()
	} catch (error) {
		if (isNewest()) assetAudienceNewestRead.delete(key)
		const confirmedAt = assetAudienceConfirmedAt.get(key)
		if (
			confirmedAt !== undefined &&
			Date.now() - confirmedAt < assetAudienceStaleIfErrorMs
		) {
			console.warn('package-app-asset-audience-stale', {
				packageId: input.packageId,
				error: error instanceof Error ? error.message : String(error),
			})
			return 'stale'
		}
		throw error
	}
	const newest = isNewest()
	if (newest) assetAudienceNewestRead.delete(key)
	if (!current) {
		// A denial always applies, even from an older read: it only narrows.
		// It also ends the newest read's right to record a confirmation it
		// may have captured before the withdrawal.
		assetAudienceNewestRead.delete(key)
		assetAudienceConfirmedAt.delete(key)
		return 'denied'
	}
	// A handed-over read answers its own caller but records nothing.
	if (!newest) return 'current'
	assetAudienceConfirmedAt.delete(key)
	assetAudienceConfirmedAt.set(key, startedAt)
	if (assetAudienceConfirmedAt.size > assetAudienceMaxEntries) {
		const oldest = assetAudienceConfirmedAt.keys().next().value
		if (oldest !== undefined) assetAudienceConfirmedAt.delete(oldest)
	}
	return 'current'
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
	const immutable = matchesImmutableAssetPrefix(
		input.relativePath,
		assets.immutablePrefixes,
	)
	let publicAsset =
		immutable && input.publicImmutableAssets && publishedCommit !== null
	let audienceStale = false
	const digest = input.savedPackage.assetsDigest
	// Check the live audience before even looking in the shared cache. An
	// earlier approval or another asset release can refer to the same commit.
	if (digest && (input.publicHistoryOnly || input.publicImmutableAssets)) {
		const current = await isCurrentPublicAssetRelease({
			db: input.env.APP_DB,
			packageId: input.savedPackage.id,
			ownerId: input.userId,
			sourceId: input.savedPackage.sourceId,
			publishedCommit,
			digest,
		})
		if (current === 'denied') return assetNotFound()
		if (current === 'stale') {
			// Served without D1's answer: nothing downstream may keep it.
			audienceStale = true
			publicAsset = false
		}
	}
	let currentObject = false
	const cacheControl =
		!publishedCommit || audienceStale
			? 'no-store'
			: publicAsset
				? publicImmutableAssetCacheControl
				: immutable
					? clientModuleCacheControl
					: staticAssetCacheControl
	const serve = async () => {
		if (digest) {
			const response = await serveExternalAsset({
				env: input.env,
				packageId: input.savedPackage.id,
				owner: input.userId,
				digest,
				request: input.request,
				path: input.relativePath,
				immutable,
				appBasePath: input.appBasePath,
				cacheControl,
				publicHistoryOnly:
					input.publicHistoryOnly || input.publicImmutableAssets,
				onCurrent: () => {
					currentObject = true
				},
			})
			if (!response) return assetNotFound()
			return publicAsset
				? markPublicImmutablePackageAppAsset(response)
				: response
		}
		const sourceFiles = await input.loadSourceFiles()
		const currentContent = sourceFiles[sourcePath]
		let asset =
			currentContent == null
				? null
				: {
						path: sourcePath,
						content: currentContent,
						commit: publishedCommit,
					}
		if (!asset && immutable && publishedCommit && !input.sealedClient) {
			asset = await findPreviouslyServedAsset({
				...input,
				packageId: input.savedPackage.id,
				sourceId: input.savedPackage.sourceId,
				publishedCommit,
			})
		}
		if (!asset) return assetNotFound()
		const contentType = inferPackageAppAssetContentType(asset.path)
		const response = createAssetResponse({
			request: input.request,
			body: snapshotStringToBytes(asset.content, asset.path),
			contentType,
			extraHeaders: contentType.startsWith('text/javascript')
				? {
						// Keep script scope inside this app, not a sibling mount.
						'Service-Worker-Allowed': `${input.appBasePath.replace(/\/+$/, '')}/`,
					}
				: undefined,
			cacheControl,
			etag: asset.commit
				? `"${asset.commit}:${asset.path.replaceAll('"', '_')}"`
				: null,
		})
		return publicAsset ? markPublicImmutablePackageAppAsset(response) : response
	}
	if (!publicAsset) return serve()
	return serveCachedImmutablePackageAppAsset({
		request: input.request,
		servingVersion: digest
			? `r2:${input.savedPackage.id}:${input.savedPackage.sourceId}:${digest}`
			: `v2:${input.savedPackage.sourceId}:${publishedCommit}`,
		shouldStore: (response) =>
			digest
				? currentObject
				: response.headers.get('ETag') ===
					`"${publishedCommit}:${sourcePath.replaceAll('"', '_')}"`,
		serve,
	})
}
