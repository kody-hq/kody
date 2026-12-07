import { reportHandledError } from '#worker/outbound/typed-failure.ts'
/**
 * `POST /v1/local-execute/package-graph` without risking the API isolate.
 *
 * A graph build loads every imported package's published artifacts (or its
 * source) and rewrites them, which takes hundreds of MB for a large private
 * package. Built inside `KodyApi`, one such build reset the shared isolate and
 * every other in-flight request with it (execution-context `execute` 503s,
 * 2026-11-13). Now:
 *
 * 1. The API isolate resolves each direct import to its package id and
 *    serving commit (D1 reads, permission-checked) and hashes them with the
 *    org, base URL, and worker version into a content-addressed cache key.
 * 2. A cached unsigned graph is signed for the caller and returned. A new
 *    commit on any imported package changes the key, so it misses.
 * 3. On a miss the build runs in a throwaway `REPO_SESSION` Durable Object.
 *    A build that exceeds the isolate's memory or CPU limits fails only its
 *    own request, with an error that names the packages.
 * 4. The isolate answers with the graph gzipped, the bytes the cache
 *    stores. Durable Object RPC caps one value at 32 MiB, so the isolate
 *    refuses a graph whose gzipped bytes would not fit.
 * 5. The API isolate stores the gzipped graph under the key. KV caches a
 *    missing key where it was read, so a write from the Durable Object's
 *    location stayed invisible to the next reads here for up to a minute.
 */
import {
	automationInternalSpecifierMarker,
	type AutomationInternalHandler,
} from '#worker/execution-contexts/automation-settings.ts'
import { resolvePackageAppRunLocations } from '#worker/package-app-public-url.ts'
import { loadPackageWasmDeniedSha256s } from './package-wasm-denylist.ts'
import { errorCauseChainIncludes } from '@kody-internal/shared/error-message.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { z } from 'zod'
import {
	AuthorizationError,
	runWithRequestPermissions,
} from '#worker/authorization/authorize.ts'
import { loadPackageSourceRowForUser } from '#worker/package-registry/source.ts'
import { listPublishedBundleArtifactsBySourceId } from '#worker/repo/published-bundle-artifacts-repo.ts'
import { servingCommitForSource } from '#worker/repo/serving-commit.ts'
import { isDurableObjectIsolateResourceLimitResetMessage } from '#worker/sentry-options.ts'
import {
	buildUnsignedLocalExecutePackageGraph,
	collectLocalExecutePackageGraphImports,
	emptyUnsignedLocalExecutePackageGraph,
	LocalExecutePackageGraphError,
	signLocalExecutePackageGraph,
	type LocalExecutePackageGraph,
	type UnsignedLocalExecutePackageGraph,
} from './local-execute-package-graph.ts'
import {
	parseKodyPackageSpecifier,
	resolveSavedPackageImport,
	missingSavedPackageAdvice,
} from './package-import-resolution.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

/** Bump when the unsigned graph shape changes. */
const cacheKeyVersion = 'v4'
const cacheKeyPrefix = `local-execute-package-graph:${cacheKeyVersion}:`
const cacheTtlSeconds = 7 * 24 * 60 * 60
/** KV values cap at 25 MiB; leave headroom for the JSON envelope. */
const maxCachedGraphBytes = 20 * 1024 * 1024
/**
 * Most module text one graph serves. The API isolate decodes, signs, and
 * serializes the whole graph, so it briefly holds about three copies in the
 * 128 MB isolate every other API request shares.
 */
export const maxServedGraphBytes = 32 * 1024 * 1024
/** Headroom below the 32 MiB Durable Object RPC value cap. */
const maxGzippedGraphBytes = 30 * 1024 * 1024
const largestModulesListed = 5

const unsignedGraphSchema = z.object({
	modules: z.array(
		z.union([
			z.object({ name: z.string(), esModule: z.string() }),
			z.object({
				name: z.string(),
				wasm: z.object({
					sha256: z.string(),
					byteSize: z.number(),
					base64: z.string().optional(),
				}),
			}),
		]),
	),
	primaryRuntimePath: z.string(),
	includesPrimaryRuntime: z.boolean(),
	imports: z.array(z.string()),
	packageIdsByImport: z.record(z.string(), z.string()),
	graphPackageIds: z.array(z.string()),
	entryPackageIds: z.array(z.string()),
	firstBundleMissingDependencyIds: z
		.object({ id: z.string(), name: z.string() })
		.optional(),
	resolvedPackageIds: z.array(z.string()),
}) satisfies z.ZodType<UnsignedLocalExecutePackageGraph>

export type IsolatedLocalExecutePackageGraphRequest = {
	userId: OwnerId
	baseUrl: string
	code: string
	/** Caller identity; the isolate recomputes its permissions from it. */
	request: RequestContext | null
	/** Declared non-exported automation handler authorized for this run only. */
	internalAutomationHandler?: AutomationInternalHandler | null
}

export type IsolatedLocalExecutePackageGraphOutcome =
	| { ok: true; gzippedGraph: ArrayBuffer }
	| {
			ok: false
			kind: 'graph'
			code: LocalExecutePackageGraphError['code']
			message: string
			details?: Record<string, unknown>
	  }
	| {
			ok: false
			kind: 'authorization'
			error: ConstructorParameters<typeof AuthorizationError>[0]
	  }

type IsolatedLocalExecutePackageGraphStub = {
	buildIsolatedLocalExecutePackageGraph(
		input: IsolatedLocalExecutePackageGraphRequest,
	): Promise<IsolatedLocalExecutePackageGraphOutcome>
}

/**
 * Serve a signed package graph for `code`: from the cache when every direct
 * import's serving commit matches a stored build, else from a build in a
 * throwaway isolate. Call inside the request's permission scope
 * (`runWithRequestPermissions`) so direct imports are access-checked here.
 */
export async function serveLocalExecutePackageGraph(input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	actorUserId: string | null
	code: string
	request: RequestContext | null
	internalAutomationHandler?: AutomationInternalHandler | null
	/** Revision the client already holds; see {@link LocalExecutePackageGraphResponse}. */
	knownRevision?: string
}): Promise<LocalExecutePackageGraphResponse> {
	const { env } = input
	const subject = { org: input.userId, actor: input.actorUserId }
	const imports = await collectLocalExecutePackageGraphImports(input.code)
	if (imports.length === 0) {
		return await signLocalExecutePackageGraph({
			env,
			graph: emptyUnsignedLocalExecutePackageGraph,
			subject,
		})
	}
	for (const specifier of imports) {
		if (
			specifier.includes(`/${automationInternalSpecifierMarker}/`) &&
			specifier !== input.internalAutomationHandler?.specifier
		) {
			throw new LocalExecutePackageGraphError(
				'package_import_unresolved',
				`Import ${specifier} is an internal automation handler specifier and is only allowed for that automation's own run.`,
			)
		}
	}

	const cache = await resolvePackageGraphCacheKey({
		env,
		baseUrl: input.baseUrl,
		userId: input.userId,
		imports,
	})
	if (cache) {
		const cached = await readCachedPackageGraph(env, cache.key)
		if (cached) {
			console.info('local-execute package graph cache hit', {
				userId: input.userId,
				imports: imports.length,
				modules: cached.modules.length,
			})
			const signed = await signAllowedPackageGraph(
				env,
				input.baseUrl,
				cached,
				subject,
			)
			if (input.knownRevision !== cache.revision) {
				return { ...signed, revision: cache.revision }
			}
			return {
				...signed,
				modules: signed.modules.filter(
					(module) => module.name === cached.primaryRuntimePath,
				),
				revision: cache.revision,
				unchanged: true,
			}
		}
	}

	console.info('local-execute package graph cache miss', {
		userId: input.userId,
		imports: imports.length,
		cacheable: cache != null,
	})
	const { graph, gzippedGraph } = await buildInThrowawayIsolate(env, {
		userId: input.userId,
		baseUrl: input.baseUrl,
		code: input.code,
		request: input.request,
		...(input.internalAutomationHandler
			? { internalAutomationHandler: input.internalAutomationHandler }
			: {}),
	})
	if (cache) await cachePackageGraph(env, cache, graph, gzippedGraph)
	const signed = await signAllowedPackageGraph(
		env,
		input.baseUrl,
		graph,
		subject,
	)
	return cache ? { ...signed, revision: cache.revision } : signed
}

/**
 * A signed graph plus its content address. With `unchanged`, `modules` holds
 * only the per-caller primary runtime shim (fresh signed bindings and app
 * locations); every other module is the client's copy at `revision`.
 */
export type LocalExecutePackageGraphResponse = LocalExecutePackageGraph & {
	revision?: string
	unchanged?: true
}

/** Checks the denylist on every request, cached graph or not, then signs. */
async function signAllowedPackageGraph(
	env: Env,
	baseUrl: string,
	graph: UnsignedLocalExecutePackageGraph,
	subject: { org: string; actor: string | null },
) {
	const wasmShas = graph.modules.flatMap((module) =>
		module.wasm ? [module.wasm.sha256] : [],
	)
	if (wasmShas.length > 0) {
		const denied = await loadPackageWasmDeniedSha256s(env)
		const blocked = wasmShas.find((sha256) => denied.has(sha256))
		if (blocked) {
			throw new LocalExecutePackageGraphError(
				'package_wasm_blocked',
				`WebAssembly module ${blocked} in this package graph is blocked.`,
			)
		}
	}
	// Resolved per request, not cached: a rename, fork, or custom domain moves
	// the app without changing the graph.
	const packageApps = await resolvePackageAppRunLocations({
		env,
		baseUrl,
		packageIds: graph.graphPackageIds,
	})
	return await signLocalExecutePackageGraph({
		env,
		graph,
		subject,
		packageApps,
	})
}

/**
 * Content address for the unsigned graph: org, base URL (baked into
 * rewritten modules), worker version (the rewrite code), and each direct
 * import's package id, serving commit, and artifact rows (a repair rebuilds
 * artifacts at the same commit; dependents of a changed dependency are
 * rebuilt too, so their rows change with it). Throws for an import that does
 * not resolve. Null when a package has no served commit yet; the build then
 * reports why.
 */
async function resolvePackageGraphCacheKey(input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	imports: ReadonlyArray<string>
}): Promise<{
	key: string
	revision: string
	packageIds: Array<string>
} | null> {
	const parts: Array<
		[string, string, string, string, Array<[string, string, string]>]
	> = []
	for (const specifier of input.imports) {
		const resolved = await resolveSavedPackageImport({
			db: input.env.APP_DB,
			userId: input.userId,
			specifier,
		})
		if (!resolved) {
			const { packageName } = parseKodyPackageSpecifier(specifier)
			const advice = await missingSavedPackageAdvice({
				env: input.env,
				orgId: input.userId,
				packageName,
			})
			throw new LocalExecutePackageGraphError(
				'package_import_unresolved',
				`Could not resolve saved package import ${specifier} for local execute: no saved package named ${packageName} in this org. ${advice}`,
			)
		}
		const [source, artifacts] = await Promise.allSettled([
			loadPackageSourceRowForUser({
				env: input.env,
				userId: input.userId,
				sourceId: resolved.row.sourceId,
			}),
			listPublishedBundleArtifactsBySourceId(
				input.env.APP_DB,
				resolved.row.userId,
				resolved.row.sourceId,
			),
		])
		if (source.status === 'rejected') throw source.reason
		const commit = servingCommitForSource(source.value)
		if (!commit) return null
		if (artifacts.status === 'rejected') throw artifacts.reason
		parts.push([
			specifier,
			resolved.row.id,
			resolved.row.sourceId,
			commit,
			artifacts.value
				.map((artifact): [string, string, string] => [
					artifact.id,
					artifact.kvKey,
					artifact.updatedAt,
				])
				.sort(([left], [right]) => left.localeCompare(right)),
		])
	}
	parts.sort(([left], [right]) => left.localeCompare(right))
	const digest = await sha256Hex(
		JSON.stringify({
			version: cacheKeyVersion,
			workerVersion: input.env.CF_VERSION_METADATA?.id ?? null,
			userId: input.userId,
			baseUrl: input.baseUrl,
			packages: parts,
		}),
	)
	return {
		key: `${cacheKeyPrefix}${digest}`,
		revision: digest,
		packageIds: [...new Set(parts.map(([, packageId]) => packageId))],
	}
}

async function readCachedPackageGraph(env: Env, key: string) {
	const bytes = await env.BUNDLE_ARTIFACTS_KV.get(key, 'arrayBuffer')
	if (bytes == null) return null
	const stored = await gunzipJson(bytes).catch((error: unknown) => {
		reportHandledError('read-cached-package-graph-decode', error)
		return null
	})
	const parsed = unsignedGraphSchema.safeParse(stored)
	return parsed.success ? parsed.data : null
}

async function gunzipJson(bytes: ArrayBuffer): Promise<unknown> {
	return await new Response(
		new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')),
	).json()
}

/** Graphs repeat module text across targets, so gzip shrinks them a lot. */
async function gzipPackageGraph(graph: UnsignedLocalExecutePackageGraph) {
	return await new Response(
		new Blob([JSON.stringify(graph)])
			.stream()
			.pipeThrough(new CompressionStream('gzip')),
	).arrayBuffer()
}

async function buildInThrowawayIsolate(
	env: Env,
	request: IsolatedLocalExecutePackageGraphRequest,
): Promise<{
	graph: UnsignedLocalExecutePackageGraph
	gzippedGraph: ArrayBuffer
}> {
	// A fresh, org-namespaced id per build puts it in its own isolate, never
	// the API isolate. The instance never touches its storage.
	const stub = env.REPO_SESSION.get(
		env.REPO_SESSION.idFromName(
			`isolated-package-graph-${request.userId}-${crypto.randomUUID()}`,
		),
	) as unknown as IsolatedLocalExecutePackageGraphStub
	let outcome: IsolatedLocalExecutePackageGraphOutcome
	try {
		outcome = await withDeadline(
			{
				label: 'stub.build_isolated_local_execute_package_graph',
				timeoutMs: outboundTimeoutMs.durableObjectLongWork,
			},
			() => stub.buildIsolatedLocalExecutePackageGraph(request),
		)
	} catch (error) {
		if (
			errorCauseChainIncludes(
				error,
				isDurableObjectIsolateResourceLimitResetMessage,
			)
		) {
			throw new LocalExecutePackageGraphError(
				'package_graph_resource_limit',
				packageGraphResourceLimitMessage(
					await collectLocalExecutePackageGraphImports(request.code),
				),
				{ cause: error },
			)
		}
		throw error
	}
	if (outcome.ok) {
		return {
			graph: unsignedGraphSchema.parse(await gunzipJson(outcome.gzippedGraph)),
			gzippedGraph: outcome.gzippedGraph,
		}
	}
	if (outcome.kind === 'authorization') {
		throw new AuthorizationError(outcome.error)
	}
	throw new LocalExecutePackageGraphError(
		outcome.code,
		outcome.message,
		outcome.details ? { details: outcome.details } : undefined,
	)
}

function packageNamesForImports(imports: ReadonlyArray<string>) {
	return [
		...new Set(
			imports.map((specifier) => {
				try {
					return parseKodyPackageSpecifier(specifier).packageName
				} catch {
					return specifier
				}
			}),
		),
	]
}

function formatMiB(bytes: number) {
	return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

type PackageGraphModuleSize = { name: string; byteSize: number }

export function measurePackageGraphModules(
	graph: UnsignedLocalExecutePackageGraph,
): Array<PackageGraphModuleSize> {
	const encoder = new TextEncoder()
	return graph.modules.map((module) => ({
		name: module.name,
		byteSize:
			module.esModule !== undefined
				? encoder.encode(module.esModule).byteLength
				: (module.wasm.base64?.length ?? 0),
	}))
}

/**
 * Refuses a graph over {@link maxServedGraphBytes} of module text, or over
 * {@link maxGzippedGraphBytes} once gzipped, with its size, the limits, and
 * its largest modules, so the caller knows what to shrink.
 */
export function assertPackageGraphWithinServedLimit(
	graph: UnsignedLocalExecutePackageGraph,
	sizes: Array<PackageGraphModuleSize>,
	gzippedByteSize?: number,
) {
	const byteSize = sizes.reduce((total, module) => total + module.byteSize, 0)
	if (
		byteSize <= maxServedGraphBytes &&
		(gzippedByteSize ?? 0) <= maxGzippedGraphBytes
	) {
		return
	}
	const largestModules = [...sizes]
		.sort((left, right) => right.byteSize - left.byteSize)
		.slice(0, largestModulesListed)
	throw new LocalExecutePackageGraphError(
		'package_graph_too_large',
		`The local execute package graph for ${packageNamesForImports(graph.imports).join(', ')} ` +
			`is ${formatMiB(byteSize)} of module text` +
			(gzippedByteSize === undefined
				? ''
				: ` (${formatMiB(gzippedByteSize)} gzipped)`) +
			', over the limit for one graph ' +
			`(${formatMiB(maxServedGraphBytes)} of module text, ${formatMiB(maxGzippedGraphBytes)} gzipped). ` +
			`Largest modules: ${largestModules
				.map((module) => `${module.name} (${formatMiB(module.byteSize)})`)
				.join(', ')}. ` +
			'Each imported export carries its own published bundle with its ' +
			'dependencies, so importing several large exports adds up. Import ' +
			'only the exports this run needs, or make them smaller (drop heavy ' +
			'dependencies, split very large entrypoints), then publish again.',
		{
			details: {
				byteSize,
				limitBytes: maxServedGraphBytes,
				...(gzippedByteSize === undefined ? {} : { gzippedByteSize }),
				gzippedLimitBytes: maxGzippedGraphBytes,
				largestModules,
			},
		},
	)
}

/** Caller-facing copy when one isolated graph build hits its limits. */
function packageGraphResourceLimitMessage(imports: ReadonlyArray<string>) {
	const packageNames = packageNamesForImports(imports)
	return (
		`Building the local execute package graph for ${packageNames.join(', ')} ` +
		"exceeded the isolated package graph builder's memory or CPU limits, " +
		'so only this request failed. ' +
		"The build loads each imported package's published modules, so its " +
		'cost grows with package size. Make the package smaller: list scripts, ' +
		'fixtures, generated or vendored code, and data files in a ' +
		'`.kodyignore` file next to package.json, split very large ' +
		'entrypoints, or drop heavy dependencies, then publish again. Import ' +
		'only the packages this run needs.'
	)
}

/**
 * The isolate side of {@link serveLocalExecutePackageGraph}: build the
 * unsigned graph under the caller's permissions. Runs in `RepoSession`.
 */
export async function runIsolatedLocalExecutePackageGraphBuild(
	env: Env,
	request: IsolatedLocalExecutePackageGraphRequest,
): Promise<IsolatedLocalExecutePackageGraphOutcome> {
	let gzippedGraph: ArrayBuffer
	try {
		const graph = await runWithRequestPermissions(
			{ env, request: request.request },
			() =>
				buildUnsignedLocalExecutePackageGraph({
					env,
					baseUrl: request.baseUrl,
					userId: request.userId,
					code: request.code,
					...(request.internalAutomationHandler
						? { internalAutomationHandler: request.internalAutomationHandler }
						: {}),
				}),
		)
		// Check module text before gzip so an oversized graph is named, not
		// lost to an isolate reset while it serializes.
		const moduleSizes = measurePackageGraphModules(graph)
		assertPackageGraphWithinServedLimit(graph, moduleSizes)
		gzippedGraph = await gzipPackageGraph(graph)
		assertPackageGraphWithinServedLimit(
			graph,
			moduleSizes,
			gzippedGraph.byteLength,
		)
	} catch (error) {
		if (error instanceof LocalExecutePackageGraphError) {
			return {
				ok: false,
				kind: 'graph',
				code: error.code,
				message: error.message,
				...(error.details ? { details: error.details } : {}),
			}
		}
		if (error instanceof AuthorizationError) {
			return {
				ok: false,
				kind: 'authorization',
				error: {
					code: error.code,
					permission: error.permission,
					orgId: error.orgId,
					resource: error.resource,
					message: error.message,
					mintScopes: error.mintScopes,
				},
			}
		}
		throw error
	}
	return { ok: true, gzippedGraph }
}

async function cachePackageGraph(
	env: Env,
	cache: { key: string; packageIds: Array<string> },
	graph: UnsignedLocalExecutePackageGraph,
	value: ArrayBuffer,
) {
	// A package resolved live beyond the keyed ones (a nested import with no
	// pinned artifact) can change without changing the key.
	const keyed = new Set(cache.packageIds)
	if (!graph.resolvedPackageIds.every((packageId) => keyed.has(packageId))) {
		return
	}
	if (value.byteLength > maxCachedGraphBytes) return
	try {
		await env.BUNDLE_ARTIFACTS_KV.put(cache.key, value, {
			expirationTtl: cacheTtlSeconds,
		})
	} catch (error) {
		console.warn('local-execute package graph cache write failed', {
			error: error instanceof Error ? error.message : String(error),
		})
	}
}
