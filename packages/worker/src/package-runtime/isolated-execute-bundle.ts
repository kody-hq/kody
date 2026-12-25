/**
 * Hosted execute bundling without risking the calling isolate.
 *
 * An execute module that imports saved `kody:@` packages or npm packages is
 * bundled in a throwaway `REPO_SESSION` Durable Object. Done inline, one
 * large import reset the shared API isolate and every other in-flight
 * request with it: first through esbuild (2026-11-13), then while loading
 * and preparing a 5 MB published artifact with esbuild skipped (2026-11-16).
 * In the throwaway isolate, a build that exceeds the memory or CPU limits
 * fails only its own request.
 * That request is refused with a message that points at `execute --local`,
 * which bundles on the caller's machine.
 *
 * Builds try a small per-org pool of instances first, because a new instance
 * pays the bundler's start-up on its first build and most execute source is
 * new. A pool instance runs one build at a time and refuses a second, which
 * then runs on the instance named for its source, as every build did before
 * the pool. So two builds never share an isolate through the pool, and a
 * build the pool's isolate could not hold is tried again where it is alone.
 */
import { executeModuleEntryFile } from '@kody-internal/shared/execute-module.ts'
import {
	errorCauseChainIncludes,
	getErrorMessage,
} from '@kody-internal/shared/error-message.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { runWithRequestPermissions } from '#worker/authorization/authorize.ts'
import {
	isMcpCallerError,
	McpCallerError,
} from '#worker/errors/caller-error.ts'
import { executeBundleResourceLimitMessage } from '#mcp/execute-bundle-limit-messages.ts'
import { executeWarmBundlerPoolFlagKey } from '#universal/feature-flags/registry.ts'
import { isFeatureEnabledForAnonymousOrg } from '#worker/feature-flags/service.ts'
import { isDurableObjectIsolateResourceLimitResetMessage } from '#worker/sentry-options.ts'
import {
	collectLiteralImportSpecifiers,
	getBarePackageNameFromSpecifier,
} from './import-specifiers.ts'
import { packageSpecifierPrefix } from './package-import-resolution.ts'
import { buildKodyModuleBundle } from './module-graph.ts'
import type { RuntimeBundle } from './runtime-bundle-types.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

class ExecuteBundleResourceLimitError extends McpCallerError {
	constructor(options?: ErrorOptions) {
		super(executeBundleResourceLimitMessage, options)
		this.name = 'ExecuteBundleResourceLimitError'
	}
}

export type IsolatedExecuteBundleRequest = {
	userId: OwnerId
	baseUrl: string
	sourceFiles: Record<string, string>
	/** Caller identity; the isolate recomputes its permissions from it. */
	request: RequestContext | null
	/**
	 * Pool instances only: answer `busy` without building when this isolate
	 * is already running a build.
	 */
	refuseWhenBusy?: true
}

export type IsolatedExecuteBundleOutcome =
	| { ok: true; bundle: RuntimeBundle }
	| { ok: false; name: string; message: string; callerError: boolean }
	| { ok: false; busy: true }

type IsolatedExecuteBundleStub = {
	buildIsolatedExecuteBundle(
		input: IsolatedExecuteBundleRequest,
	): Promise<IsolatedExecuteBundleOutcome>
}

/**
 * True when bundling loads code Kody does not ship in the runtime: a saved
 * package or an npm package. `kody:runtime` and relative imports cost nothing.
 */
async function importsPackages(code: string) {
	if (!code.includes('import') && !code.includes('from')) return false
	return (await collectLiteralImportSpecifiers(code)).some(
		(specifier) =>
			specifier.startsWith(packageSpecifierPrefix) ||
			getBarePackageNameFromSpecifier(specifier) != null,
	)
}

/**
 * Bundle an ad hoc execute module. A module with no package imports is built
 * here; any other module is bundled in a throwaway isolate.
 */
export async function buildExecuteModuleBundle(input: {
	env: Env
	baseUrl: string
	userId: OwnerId | null
	code: string
	sourceFiles: Record<string, string>
	request: RequestContext | null
}): Promise<RuntimeBundle> {
	if (!(await importsPackages(input.code))) {
		return await buildAdHocExecuteBundle(input.env, {
			...input,
			userId: input.userId ?? '',
		})
	}
	if (!input.userId) {
		throw new McpCallerError(
			'Authenticated user is required to import packages.',
		)
	}
	const ownerId = input.userId
	const request: IsolatedExecuteBundleRequest = {
		userId: ownerId,
		baseUrl: input.baseUrl,
		sourceFiles: input.sourceFiles,
		request: input.request,
	}
	let outcome: IsolatedExecuteBundleOutcome | null = null
	if (await executeWarmBundlerPoolEnabled(input.env, ownerId)) {
		// In order, so one caller's builds keep reaching the first instance:
		// its bundler stays started and it holds the bundle cache of a repeat.
		for (let slot = 0; slot < executeBundlePoolSize; slot += 1) {
			try {
				outcome = await callIsolatedExecuteBundle(
					input.env,
					`isolated-execute-bundle-pool-${ownerId}-${slot}`,
					{ ...request, refuseWhenBusy: true },
				)
			} catch (error) {
				// The pool's isolate keeps what earlier builds left in memory, so
				// a reset there does not show this build is too large. Only the
				// build on its own instance decides that.
				if (!isIsolateResourceLimitReset(error)) throw error
				outcome = null
				break
			}
			if (outcome.ok || !('busy' in outcome)) break
		}
	}
	if (outcome === null || (!outcome.ok && 'busy' in outcome)) {
		// One org-namespaced instance per source keeps the build out of the
		// calling isolate, and a repeat of the same module reaches the instance
		// whose isolate already holds its bundle cache. The instance never
		// touches its storage.
		try {
			outcome = await callIsolatedExecuteBundle(
				input.env,
				await isolatedExecuteBundleInstanceName(ownerId, input.sourceFiles),
				request,
			)
		} catch (error) {
			if (isIsolateResourceLimitReset(error)) {
				throw new ExecuteBundleResourceLimitError({ cause: error })
			}
			throw error
		}
	}
	if (outcome.ok) return outcome.bundle
	if ('busy' in outcome) {
		throw new Error('The execute bundle isolate refused a build it must run.')
	}
	const error = outcome.callerError
		? new McpCallerError(outcome.message)
		: new Error(outcome.message)
	error.name = outcome.name
	throw error
}

function isIsolateResourceLimitReset(error: unknown) {
	return errorCauseChainIncludes(
		error,
		isDurableObjectIsolateResourceLimitResetMessage,
	)
}

async function callIsolatedExecuteBundle(
	env: Env,
	instanceName: string,
	request: IsolatedExecuteBundleRequest,
) {
	const stub = env.REPO_SESSION.get(
		env.REPO_SESSION.idFromName(instanceName),
	) as unknown as IsolatedExecuteBundleStub
	return await withDeadline(
		{
			label: 'stub.build_isolated_execute_bundle',
			timeoutMs: outboundTimeoutMs.durableObjectLongWork,
		},
		() => stub.buildIsolatedExecuteBundle(request),
	)
}

/** `RepoSession` name for one org's build of one set of source files. */
async function isolatedExecuteBundleInstanceName(
	userId: OwnerId,
	sourceFiles: Record<string, string>,
) {
	const files = Object.keys(sourceFiles)
		.sort()
		.map((path) => [path, sourceFiles[path]])
	return `isolated-execute-bundle-${userId}-${await sha256Hex(JSON.stringify(files))}`
}

/**
 * Pool instances per org, tried in order. A busy one answers in a few
 * milliseconds, so a larger pool costs an org's concurrent builds little; it
 * is small because each instance is an isolate kept in memory.
 */
export const executeBundlePoolSize = 2

const poolFlagTtlMs = 30_000
const poolFlagCacheLimit = 2_000
const poolFlagCache = new Map<string, { enabled: boolean; expiresAt: number }>()

/**
 * The pool's off switch, read at most once per org every 30 seconds in each
 * isolate. Off, or a failed read, builds every module on the instance named
 * for its source.
 */
async function executeWarmBundlerPoolEnabled(env: Env, ownerId: OwnerId) {
	const now = Date.now()
	const cached = poolFlagCache.get(ownerId)
	if (cached && now < cached.expiresAt) return cached.enabled
	let enabled = false
	if (env.APP_DB) {
		try {
			enabled = await isFeatureEnabledForAnonymousOrg(
				env.APP_DB,
				executeWarmBundlerPoolFlagKey,
				ownerId,
			)
		} catch (error) {
			// A database created without migrations (a test or preview database)
			// has no flags; that is not a failed read.
			if (!getErrorMessage(error).includes('no such table: feature_flag')) {
				console.warn('execute-warm-bundler-pool-flag-read-failed', error)
			}
		}
	}
	if (poolFlagCache.size >= poolFlagCacheLimit && !poolFlagCache.has(ownerId)) {
		const oldest = poolFlagCache.keys().next().value
		if (oldest !== undefined) poolFlagCache.delete(oldest)
	}
	poolFlagCache.set(ownerId, { enabled, expiresAt: now + poolFlagTtlMs })
	return enabled
}

/**
 * Start times of the builds running in this isolate. A build its caller has
 * stopped waiting for no longer counts, so one that never settles cannot
 * keep a pool instance refusing work.
 */
let activeBuildStarts: Array<number> = []

/** The isolate side of {@link buildExecuteModuleBundle}. Runs in `RepoSession`. */
export async function runIsolatedExecuteBundleBuild(
	env: Env,
	request: IsolatedExecuteBundleRequest,
): Promise<IsolatedExecuteBundleOutcome> {
	const now = Date.now()
	activeBuildStarts = activeBuildStarts.filter(
		(startedAt) => now - startedAt < outboundTimeoutMs.durableObjectLongWork,
	)
	if (request.refuseWhenBusy && activeBuildStarts.length > 0) {
		return { ok: false, busy: true }
	}
	activeBuildStarts.push(now)
	try {
		const bundle = await runWithRequestPermissions(
			{ env, request: request.request },
			() => buildAdHocExecuteBundle(env, request),
		)
		return { ok: true, bundle }
	} catch (error) {
		// Error classes do not survive the RPC boundary; carry what callers read.
		return {
			ok: false,
			name: error instanceof Error ? error.name : 'Error',
			message: getErrorMessage(error),
			callerError: isMcpCallerError(error),
		}
	} finally {
		const index = activeBuildStarts.indexOf(now)
		if (index !== -1) activeBuildStarts.splice(index, 1)
	}
}

async function buildAdHocExecuteBundle(
	env: Env,
	input: {
		userId: string
		baseUrl: string
		sourceFiles: Record<string, string>
	},
) {
	return await buildKodyModuleBundle({
		env,
		baseUrl: input.baseUrl,
		userId: input.userId,
		sourceFiles: input.sourceFiles,
		entryPoint: executeModuleEntryFile,
		reuseCachedBundle: true,
		bundleContext: 'ad-hoc-execute',
		attachPublishedArtifacts: true,
	})
}
