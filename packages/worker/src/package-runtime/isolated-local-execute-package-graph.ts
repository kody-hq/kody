import { reportHandledError } from '#worker/outbound/typed-failure.ts'
/**
 * Serve imported package graphs outside the API isolate.
 *
 * 1. The API resolves direct imports and keys the graph on their serving
 *    commits and artifact rows, plus the org, base URL, and worker version.
 * 2. A throwaway `REPO_SESSION` Durable Object reads or builds the unsigned
 *    graph, checks the served-size limit, signs it, and serializes the response.
 * 3. The API forwards the JSON response body from RPC as a stream.
 *
 * When the client already holds the current graph, the API answers from a
 * small summary stored beside it and never reads the graph itself.
 */
import {
	automationInternalSpecifierMarker,
	type AutomationInternalHandler,
} from '#worker/execution-contexts/automation-settings.ts'
import { resolvePackageAppRunLocations } from '#worker/package-app-public-url.ts'
import { getPackageAppBaseUrl } from '#worker/app-base-url.ts'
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
import { isSandboxMemoryLimitError } from '#worker/mcp/sandbox-cpu-limit.ts'
import {
	assertNativeOutputMatchesSchema,
	shouldCheckNativeOutput,
} from '#worker/open-api/native-output-check.ts'
import { localExecutePackageGraphOutputSchema } from './local-execute-package-graph-output.ts'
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

/** Bump when the unsigned graph or its cache envelope changes. */
const cacheKeyVersion = 'v7'
const cacheKeyPrefix = `local-execute-package-graph:${cacheKeyVersion}:`
const cacheTtlSeconds = 7 * 24 * 60 * 60
/** KV values cap at 25 MiB; leave headroom for the size metadata. */
const maxCachedGraphBytes = 20 * 1024 * 1024
/**
 * Most module text one graph serves. A graph can take several times its
 * UTF-8 byte size to decode and serialize, so keep those copies out of the
 * shared API isolate rather than reducing the supported graph size.
 */
export const maxServedGraphBytes = 32 * 1024 * 1024
/** Headroom below the 32 MiB Durable Object RPC value cap. */
const maxGzippedGraphBytes = 30 * 1024 * 1024
/** The API parses summaries, so they stay small whatever the graph size. */
const maxGraphSummaryBytes = 64 * 1024
/** A summary never changes under its content-addressed key. */
const graphSummaryEdgeCacheSeconds = 60 * 60
const largestModulesListed = 5
const maxCacheHeaderBytes = 64 * 1024
const cacheHeaderLengthBytes = 4
const graphSizeSchema = z.object({
	byteSize: z.number().int().nonnegative(),
	largestModules: z
		.array(
			z.object({ name: z.string(), byteSize: z.number().int().nonnegative() }),
		)
		.max(largestModulesListed),
})
type PackageGraphSize = z.infer<typeof graphSizeSchema>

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

/** What an `unchanged` response needs from a cached graph: no module text. */
const graphSummarySchema = z.object({
	graph: unsignedGraphSchema.omit({ modules: true }),
	wasmSha256s: z.array(z.string()),
})

export type IsolatedLocalExecutePackageGraphRequest = {
	userId: OwnerId
	baseUrl: string
	code: string
	/** Caller identity; the isolate recomputes its permissions from it. */
	request: RequestContext | null
	/** Declared non-exported automation handler authorized for this run only. */
	internalAutomationHandler?: AutomationInternalHandler | null
}

type IsolatedPackageGraphFailure =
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

export type IsolatedLocalExecutePackageGraphOutcome =
	| { ok: true; gzippedGraph: ArrayBuffer }
	| IsolatedPackageGraphFailure

type PackageGraphCache = {
	key: string
	revision: string
	packageIds: Array<string>
}

export type IsolatedLocalExecutePackageGraphServeRequest =
	IsolatedLocalExecutePackageGraphRequest & {
		actorUserId: string | null
		imports: Array<string>
		cache: PackageGraphCache | null
		knownRevision?: string
		validateOutput: boolean
		packageAppBaseUrl: string | null
	}

type ServedPackageGraph = Pick<
	LocalExecutePackageGraph,
	'entryPackageIds' | 'firstBundleMissingDependencyIds'
> & {
	response: Response
	packageIds: Array<string>
	firstWasmModuleName?: string
}

export type IsolatedLocalExecutePackageGraphServeOutcome =
	| { ok: true; served: ServedPackageGraph }
	| IsolatedPackageGraphFailure

/**
 * Serve a signed package graph for `code`. A throwaway isolate handles both
 * cache hits and builds for code with package imports. Call inside the
 * request's permission scope (`runWithRequestPermissions`) so direct imports
 * are access-checked here.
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
}): Promise<ServedPackageGraph> {
	const { env } = input
	const subject = { org: input.userId, actor: input.actorUserId }
	const imports = await collectLocalExecutePackageGraphImports(input.code)
	if (imports.length === 0) {
		return packageGraphResponse(
			await signLocalExecutePackageGraph({
				env,
				graph: emptyUnsignedLocalExecutePackageGraph,
				subject,
			}),
			shouldCheckNativeOutput(env),
		)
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

	try {
		const { env, ...request } = input
		const cache = await resolvePackageGraphCacheKey({
			...request,
			env,
			imports,
		})
		if (cache && input.knownRevision === cache.revision) {
			const unchanged = await serveUnchangedPackageGraph({
				env,
				baseUrl: input.baseUrl,
				cache,
				subject,
			})
			if (unchanged) return unchanged
		}
		const stub = env.REPO_SESSION.get(
			env.REPO_SESSION.idFromName(
				`isolated-package-graph-${input.userId}-${crypto.randomUUID()}`,
			),
		)
		const outcome = await withDeadline(
			{
				label: 'stub.serve_isolated_local_execute_package_graph',
				timeoutMs: outboundTimeoutMs.durableObjectLongWork,
			},
			() =>
				stub.serveIsolatedLocalExecutePackageGraph({
					...request,
					imports,
					cache,
					validateOutput: shouldCheckNativeOutput(env),
					packageAppBaseUrl: getPackageAppBaseUrl({ env }),
				}),
		)
		if (outcome.ok) return outcome.served
		if (outcome.kind === 'authorization')
			throw new AuthorizationError(outcome.error)
		throw new LocalExecutePackageGraphError(
			outcome.code,
			outcome.message,
			outcome.details ? { details: outcome.details } : undefined,
		)
	} catch (error) {
		if (isPackageGraphResourceLimitError(error)) {
			throw new LocalExecutePackageGraphError(
				'package_graph_resource_limit',
				packageGraphResourceLimitMessage(imports),
				{ cause: error },
			)
		}
		throw error
	}
}

/**
 * Answer a client that already holds the graph at `cache.revision` from the
 * stored summary. Null when there is no usable summary; the isolate then
 * serves the request.
 */
async function serveUnchangedPackageGraph(input: {
	env: Env
	baseUrl: string
	cache: PackageGraphCache
	subject: { org: string; actor: string | null }
}): Promise<ServedPackageGraph | null> {
	const { env, cache } = input
	const summary = await readPackageGraphSummary(env, cache.key)
	if (!summary) return null
	console.info('local-execute package graph unchanged', {
		userId: input.subject.org,
		imports: summary.graph.imports.length,
	})
	const signed = await signAllowedPackageGraph(
		env,
		input.baseUrl,
		getPackageAppBaseUrl({ env }),
		// Without modules, signing returns only the runtime shim.
		{ ...summary.graph, modules: [] },
		summary.wasmSha256s,
		input.subject,
	)
	return packageGraphResponse(
		{ ...signed, revision: cache.revision, unchanged: true },
		shouldCheckNativeOutput(env),
	)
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

function packageGraphResponse(
	graph: LocalExecutePackageGraphResponse,
	validateOutput: boolean,
): ServedPackageGraph {
	const { entryPackageIds, firstBundleMissingDependencyIds, ...body } = graph
	if (validateOutput) {
		assertNativeOutputMatchesSchema({
			operationId: 'localExecutePackageGraph',
			outputSchema: localExecutePackageGraphOutputSchema,
			result: body,
		})
	}
	const firstWasmModuleName = body.modules.find((module) => module.wasm)?.name
	return {
		response: Response.json(body),
		packageIds: Object.keys(body.packageBindings),
		entryPackageIds,
		...(firstBundleMissingDependencyIds
			? { firstBundleMissingDependencyIds }
			: {}),
		...(firstWasmModuleName === undefined ? {} : { firstWasmModuleName }),
	}
}

function graphWasmSha256s(graph: UnsignedLocalExecutePackageGraph) {
	return graph.modules.flatMap((module) =>
		module.wasm ? [module.wasm.sha256] : [],
	)
}

/** Checks the denylist on every request, cached graph or not, then signs. */
async function signAllowedPackageGraph(
	env: Env,
	baseUrl: string,
	packageAppBaseUrl: string | null,
	graph: UnsignedLocalExecutePackageGraph,
	wasmShas: Array<string>,
	subject: { org: string; actor: string | null },
) {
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
		env: { APP_DB: env.APP_DB, PACKAGE_APP_BASE_URL: packageAppBaseUrl },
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
}): Promise<PackageGraphCache | null> {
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

async function readCachedPackageGraph(
	env: Env,
	key: string,
	imports: Array<string>,
) {
	const bytes = await env.BUNDLE_ARTIFACTS_KV.get(key, 'arrayBuffer')
	if (!bytes || bytes.byteLength <= cacheHeaderLengthBytes) return null
	const headerLength = new DataView(bytes).getUint32(0)
	const bodyOffset = cacheHeaderLengthBytes + headerLength
	if (headerLength > maxCacheHeaderBytes || bodyOffset >= bytes.byteLength)
		return null
	try {
		const metadata = graphSizeSchema.safeParse(
			JSON.parse(
				new TextDecoder().decode(
					new Uint8Array(bytes, cacheHeaderLengthBytes, headerLength),
				),
			),
		)
		if (!metadata.success) return null
		const gzippedByteSize = bytes.byteLength - bodyOffset
		assertGraphSizeWithinServedLimit(imports, metadata.data, gzippedByteSize)
		const parsed = unsignedGraphSchema.safeParse(
			await gunzipJson(new Uint8Array(bytes, bodyOffset)),
		)
		return parsed.success ? parsed.data : null
	} catch (error) {
		if (
			error instanceof LocalExecutePackageGraphError ||
			isPackageGraphResourceLimitError(error)
		)
			throw error
		reportHandledError('read-cached-package-graph-decode', error)
		return null
	}
}

function packageGraphSummaryKey(cacheKey: string) {
	return `${cacheKey}:summary`
}

async function readPackageGraphSummary(env: Env, cacheKey: string) {
	try {
		const stored = await withDeadline(
			{
				label: 'kv.read_package_graph_summary',
				timeoutMs: outboundTimeoutMs.kv,
			},
			() =>
				env.BUNDLE_ARTIFACTS_KV.get(packageGraphSummaryKey(cacheKey), {
					type: 'json',
					cacheTtl: graphSummaryEdgeCacheSeconds,
				}),
		)
		const parsed = graphSummarySchema.safeParse(stored)
		return parsed.success ? parsed.data : null
	} catch (error) {
		reportHandledError('read-package-graph-summary', error)
		return null
	}
}

async function cachePackageGraphSummary(
	env: Env,
	cacheKey: string,
	graph: UnsignedLocalExecutePackageGraph,
) {
	const { modules: _modules, ...rest } = graph
	const summary = JSON.stringify({
		graph: rest,
		wasmSha256s: graphWasmSha256s(graph),
	} satisfies z.input<typeof graphSummarySchema>)
	if (new TextEncoder().encode(summary).byteLength > maxGraphSummaryBytes) {
		return
	}
	try {
		await env.BUNDLE_ARTIFACTS_KV.put(
			packageGraphSummaryKey(cacheKey),
			summary,
			{ expirationTtl: cacheTtlSeconds },
		)
	} catch (error) {
		reportHandledError('write-package-graph-summary', error)
	}
}

async function gunzipJson(bytes: Uint8Array<ArrayBuffer>): Promise<unknown> {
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
	assertGraphSizeWithinServedLimit(
		graph.imports,
		summarizeModuleSizes(sizes),
		gzippedByteSize,
	)
}

function summarizeModuleSizes(
	sizes: Array<PackageGraphModuleSize>,
): PackageGraphSize {
	return {
		byteSize: sizes.reduce((total, module) => total + module.byteSize, 0),
		largestModules: [...sizes]
			.sort((left, right) => right.byteSize - left.byteSize)
			.slice(0, largestModulesListed),
	}
}

function assertGraphSizeWithinServedLimit(
	imports: ReadonlyArray<string>,
	{ byteSize, largestModules }: PackageGraphSize,
	gzippedByteSize?: number,
) {
	if (
		byteSize <= maxServedGraphBytes &&
		(gzippedByteSize ?? 0) <= maxGzippedGraphBytes
	) {
		return
	}
	throw new LocalExecutePackageGraphError(
		'package_graph_too_large',
		`The local execute package graph for ${packageNamesForImports(imports).join(', ')} ` +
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
		`Preparing the local execute package graph for ${packageNames.join(', ')} ` +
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

function isPackageGraphResourceLimitError(error: unknown) {
	return (
		isSandboxMemoryLimitError(error) ||
		errorCauseChainIncludes(
			error,
			isDurableObjectIsolateResourceLimitResetMessage,
		)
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
	return captureGraphFailure(async () => {
		const { gzippedGraph } = await buildSizedUnsignedGraph(env, request)
		return { ok: true, gzippedGraph }
	})
}

async function buildSizedUnsignedGraph(
	env: Env,
	request: IsolatedLocalExecutePackageGraphRequest,
) {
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
	const size = summarizeModuleSizes(measurePackageGraphModules(graph))
	assertGraphSizeWithinServedLimit(graph.imports, size)
	const gzippedGraph = await gzipPackageGraph(graph)
	assertGraphSizeWithinServedLimit(graph.imports, size, gzippedGraph.byteLength)
	return { graph, size, gzippedGraph }
}

export async function runIsolatedLocalExecutePackageGraphServe(
	env: Env,
	input: IsolatedLocalExecutePackageGraphServeRequest,
): Promise<IsolatedLocalExecutePackageGraphServeOutcome> {
	return captureGraphFailure(async () => {
		const { userId, actorUserId, imports, baseUrl, cache } = input
		let graph = cache
			? await readCachedPackageGraph(env, cache.key, imports)
			: null
		const hit = graph !== null
		if (graph) {
			console.info('local-execute package graph cache hit', {
				userId,
				imports: imports.length,
				modules: graph.modules.length,
			})
		} else {
			console.info('local-execute package graph cache miss', {
				userId,
				imports: imports.length,
				cacheable: cache != null,
			})
			const built = await buildSizedUnsignedGraph(env, input)
			graph = built.graph
			if (cache) await cachePackageGraph(env, cache, built)
		}
		const signed = await signAllowedPackageGraph(
			env,
			baseUrl,
			input.packageAppBaseUrl,
			graph,
			graphWasmSha256s(graph),
			{
				org: userId,
				actor: actorUserId,
			},
		)
		const unchanged = hit && cache && input.knownRevision === cache.revision
		return {
			ok: true,
			served: packageGraphResponse(
				{
					...signed,
					...(cache ? { revision: cache.revision } : {}),
					...(unchanged
						? {
								unchanged: true,
								modules: signed.modules.filter(
									(module) => module.name === graph.primaryRuntimePath,
								),
							}
						: {}),
				},
				input.validateOutput,
			),
		}
	})
}

async function captureGraphFailure<T>(
	run: () => Promise<T>,
): Promise<T | IsolatedPackageGraphFailure> {
	try {
		return await run()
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
}

async function cachePackageGraph(
	env: Env,
	cache: { key: string; packageIds: Array<string> },
	{
		graph,
		gzippedGraph,
		size,
	}: Awaited<ReturnType<typeof buildSizedUnsignedGraph>>,
) {
	// A package resolved live beyond the keyed ones (a nested import with no
	// pinned artifact) can change without changing the key.
	const keyed = new Set(cache.packageIds)
	if (!graph.resolvedPackageIds.every((packageId) => keyed.has(packageId))) {
		return
	}
	if (gzippedGraph.byteLength > maxCachedGraphBytes) return
	const header = new TextEncoder().encode(JSON.stringify(size))
	if (header.byteLength > maxCacheHeaderBytes) return
	const headerLength = new ArrayBuffer(cacheHeaderLengthBytes)
	new DataView(headerLength).setUint32(0, header.byteLength)
	try {
		await Promise.all([
			env.BUNDLE_ARTIFACTS_KV.put(
				cache.key,
				new Blob([headerLength, header, gzippedGraph]).stream(),
				{
					expirationTtl: cacheTtlSeconds,
				},
			),
			cachePackageGraphSummary(env, cache.key, graph),
		])
	} catch (error) {
		if (isPackageGraphResourceLimitError(error)) throw error
		console.warn('local-execute package graph cache write failed', {
			error: error instanceof Error ? error.message : String(error),
		})
	}
}
