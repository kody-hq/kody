// effect-edge: published package promise cache create callbacks must return Promises
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { toServingSourceView } from '#worker/repo/serving-commit.ts'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import {
	getPackageAppAssetsDirectory,
	getPackageAppClientEntryPath,
	parseAuthoredPackageJson,
} from '#worker/package-registry/manifest.ts'
import {
	createPublishedPackageCacheKey,
	createPublishedPackagePromiseCache,
} from '#worker/package-registry/published-package-cache.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import { buildKodyAppClientBundle } from './module-graph-client-bundle.ts'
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
	return Option.getOrNull(Option.liftThrowable(decodeURIComponent)(encoded))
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
const loadFreshPersistablePackageSource = Effect.fnUntraced(function* (input: {
	env: Env
	userId: string
	sourceId: string
}) {
	const source = yield* legacy('getEntitySourceById', () =>
		getEntitySourceById(input.env.APP_DB, input.sourceId),
	)
	if (!source || source.user_id !== input.userId) {
		return yield* Effect.fail(
			new Error(`Saved package source "${input.sourceId}" was not found.`),
		)
	}
	return toServingSourceView(source)
})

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

const loadSourceFilesOrThrow = Effect.fnUntraced(function* (input: {
	sourceFiles?: Record<string, string>
	loadSourceFiles?: () => Promise<Record<string, string>>
}) {
	if (input.sourceFiles) return input.sourceFiles
	if (!input.loadSourceFiles) {
		return yield* Effect.fail(
			new Error(
				'Saved package source files are required to build the app client bundle.',
			),
		)
	}
	const loadSourceFiles = input.loadSourceFiles
	return yield* legacy('loadSourceFiles', () => loadSourceFiles())
})

const resolvePackageAppClientArtifactUncached = Effect.fnUntraced(
	function* (input: {
		env: Env
		userId: string
		clientEntry: string
		savedPackage: PackageAppAssetSavedPackage
		loadSourceFiles?: () => Promise<Record<string, string>>
		sourceFiles?: Record<string, string>
	}): Effect.fn.Return<PackageAppClientArtifact | null, unknown> {
		if (input.savedPackage.publishedCommit) {
			const loaded = yield* loadPublishedBundleArtifactByIdentity({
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
		const sourceFiles = yield* loadSourceFilesOrThrow(input)
		const rebuildEntry = yield* Effect.try({
			try: () =>
				resolveClientEntryFromSourceFiles({
					sourceFiles,
					manifestPath: input.savedPackage.manifestPath,
				}),
			catch: (error) => error,
		})
		if (!rebuildEntry) return null
		yield* Effect.try({
			try: () =>
				assertPublishedSourceCanRebuildWithoutInstallingDeps({
					sourceFiles,
					bundleLabel: `Saved package app client "${input.savedPackage.kodyId}"`,
				}),
			catch: (error) => error,
		})
		const compiled = yield* legacy('buildKodyAppClientBundle', () =>
			buildKodyAppClientBundle({
				env: input.env,
				sourceFiles,
				entryPoint: rebuildEntry,
			}),
		)
		if (input.savedPackage.publishedCommit) {
			const persistableSource = yield* loadFreshPersistablePackageSource({
				env: input.env,
				userId: input.userId,
				sourceId: input.savedPackage.sourceId,
			})
			yield* persistPublishedBundleArtifact({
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
	},
)

/**
 * The published browser bundle for `kody.app.client`, or `null` when the
 * manifest declares no client. Cached per (user, source, commit) so warm
 * serves and worker-option builds share one KV read.
 */
export const resolvePackageAppClientArtifact = Effect.fn(
	'package-app-assets.resolvePackageAppClientArtifact',
)(function* (input: {
	env: Env
	userId: string
	manifest: AuthoredPackageJson
	savedPackage: PackageAppAssetSavedPackage
	loadSourceFiles?: () => Promise<Record<string, string>>
	sourceFiles?: Record<string, string>
}): Effect.fn.Return<PackageAppClientArtifact | null, unknown> {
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
	const uncached = resolvePackageAppClientArtifactUncached({
		...input,
		clientEntry,
	})
	if (!cacheKey) return yield* uncached
	return yield* legacy('packageAppClientArtifactCache.getOrCreate', () =>
		packageAppClientArtifactCache.getOrCreate({
			cacheKey,
			create: () => runEdge(uncached),
		}),
	)
})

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
		...input.extraHeaders,
	})
	if (input.etag) {
		headers.set('ETag', input.etag)
		if (input.request.headers.get('If-None-Match') === input.etag) {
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

/**
 * Answer one `/_assets/<relativePath>` request for the owner's hosted app.
 * The caller has already authenticated the owner and resolved the saved
 * package; this only decides between the client bundle, a static asset, and
 * 404.
 */
export const servePackageAppAssetRequest = Effect.fn(
	'package-app-assets.servePackageAppAssetRequest',
)(function* (input: {
	request: Request
	env: Env
	userId: string
	manifest: AuthoredPackageJson
	savedPackage: PackageAppAssetSavedPackage
	loadSourceFiles: () => Promise<Record<string, string>>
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
	if (input.relativePath === packageAppVersionAssetName) {
		const artifact = yield* resolvePackageAppClientArtifact(input)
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
		const artifact = yield* resolvePackageAppClientArtifact(input)
		const module = artifact?.modules[bundledWasmModulePath(clientWasmSha256)]
		if (typeof module === 'object' && module.wasm !== undefined) {
			const denied = yield* loadPackageWasmDeniedSha256s(input.env)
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
		const artifact = yield* resolvePackageAppClientArtifact(input)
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
	const assetsDirectory = getPackageAppAssetsDirectory(input.manifest)
	if (!assetsDirectory) return assetNotFound()
	const sourcePath = resolvePackageAppAssetSourcePath({
		assetsDirectory,
		relativePath: input.relativePath,
	})
	if (!sourcePath) return assetNotFound()
	const sourceFiles = yield* legacy('loadSourceFiles', () =>
		input.loadSourceFiles(),
	)
	const content = sourceFiles[sourcePath]
	if (content == null) return assetNotFound()
	const publishedCommit = input.savedPackage.publishedCommit
	const contentType = inferPackageAppAssetContentType(sourcePath)
	return createAssetResponse({
		request: input.request,
		body: snapshotStringToBytes(content, sourcePath),
		contentType,
		extraHeaders: contentType.startsWith('text/javascript')
			? {
					// Slash-terminated: scope matching is a string-prefix check, so a
					// bare `/packages/app` would also let this worker claim the
					// sibling mount `/packages/app-secret` on the same origin.
					'Service-Worker-Allowed': `${input.appBasePath.replace(/\/+$/, '')}/`,
				}
			: undefined,
		// The published snapshot is immutable per commit, so the commit plus
		// path is a strong validator without hashing the bytes per request.
		cacheControl: publishedCommit ? staticAssetCacheControl : 'no-store',
		etag: publishedCommit
			? `"${publishedCommit}:${sourcePath.replaceAll('"', '_')}"`
			: null,
	})
})
