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
 * With the `execute-warm-bundler-pool` flag on for the org, a build tries a
 * small per-org pool of instances first, because a new instance pays the
 * bundler's start-up on its first build and most execute source is new. A
 * pool instance admits a build only while its isolate runs no other build,
 * and stays busy until that build has settled, however long that takes. A
 * build falls back to the instance named for its source if all slots are busy
 * or a pool call resets, fails before returning an outcome, or returns an
 * invalid reply. A pool call deadline or an accepted build's error is returned
 * to the caller without falling back.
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
import { isOrgRoutingFeatureEnabled } from '#worker/feature-flags/service.ts'
import { isDurableObjectIsolateResourceLimitResetMessage } from '#worker/sentry-options.ts'
import {
	collectLiteralImportSpecifiers,
	getBarePackageNameFromSpecifier,
} from './import-specifiers.ts'
import { packageSpecifierPrefix } from './package-import-resolution.ts'
import { buildKodyModuleBundle } from './module-graph.ts'
import type { RuntimeBundle } from './runtime-bundle-types.ts'
import {
	isDeadlineExceededError,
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
}

export type IsolatedExecuteBundleOutcome =
	| { ok: true; bundle: RuntimeBundle }
	| { ok: false; name: string; message: string; callerError: boolean }

/**
 * Marks an answer as coming from code that admits one build at a time. The
 * caller uses a pool instance's answer only when it carries this value.
 */
const executeBundlePoolProtocol = 'execute-bundle-pool-1'

/** A pool instance's answer: it ran the build, or refused it without building. */
export type PooledExecuteBundleReply =
	| { pool: typeof executeBundlePoolProtocol; busy: true }
	| {
			pool: typeof executeBundlePoolProtocol
			busy: false
			outcome: IsolatedExecuteBundleOutcome
	  }

type IsolatedExecuteBundleStub = {
	buildIsolatedExecuteBundle(
		input: IsolatedExecuteBundleRequest,
	): Promise<IsolatedExecuteBundleOutcome>
	/**
	 * Not on a `RepoSession` that predates the pool, so such an instance
	 * rejects the call and never runs a pool build without the busy check.
	 */
	buildPooledExecuteBundle(
		input: IsolatedExecuteBundleRequest,
	): Promise<unknown>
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
	let outcome = (await executeWarmBundlerPoolEnabled(input.env, ownerId))
		? await buildOnExecuteBundlePool(input.env, ownerId, request)
		: null
	if (outcome === null) {
		// One org-namespaced instance per source keeps the build out of the
		// calling isolate, and a repeat of the same module reaches the instance
		// whose isolate already holds its bundle cache. The instance never
		// touches its storage.
		try {
			const stub = isolatedExecuteBundleStub(
				input.env,
				await isolatedExecuteBundleInstanceName(ownerId, input.sourceFiles),
			)
			outcome = await withDeadline(
				{
					label: 'stub.build_isolated_execute_bundle',
					timeoutMs: outboundTimeoutMs.durableObjectLongWork,
				},
				() => stub.buildIsolatedExecuteBundle(request),
			)
		} catch (error) {
			if (isIsolateResourceLimitReset(error)) {
				throw new ExecuteBundleResourceLimitError({ cause: error })
			}
			throw error
		}
	}
	if (outcome.ok) return outcome.bundle
	const error = outcome.callerError
		? new McpCallerError(outcome.message)
		: new Error(outcome.message)
	error.name = outcome.name
	throw error
}

/**
 * The build's outcome from a pool instance, or null when the pool did not
 * take it and it must run on the instance named for its source.
 */
async function buildOnExecuteBundlePool(
	env: Env,
	ownerId: OwnerId,
	request: IsolatedExecuteBundleRequest,
): Promise<IsolatedExecuteBundleOutcome | null> {
	// In order, so one caller's builds keep reaching the first instance: its
	// bundler stays started and it holds the bundle cache of a repeat.
	for (let slot = 0; slot < executeBundlePoolSize; slot += 1) {
		let answer: unknown
		try {
			const stub = isolatedExecuteBundleStub(
				env,
				`isolated-execute-bundle-pool-${ownerId}-${slot}`,
			)
			// The label and time allowed for a build on its own instance, so a
			// build that runs out of time fails the same way from either.
			answer = await withDeadline(
				{
					label: 'stub.build_isolated_execute_bundle',
					timeoutMs: outboundTimeoutMs.durableObjectLongWork,
				},
				() => stub.buildPooledExecuteBundle(request),
			)
		} catch (error) {
			// The build ran for the whole deadline. The instance named for its
			// source allows the same time, so the caller gets this failure now.
			if (isDeadlineExceededError(error)) throw error
			// A reset here does not show this build is too large, because the
			// pool's isolate keeps what earlier builds left in memory. An
			// instance still on code from before the pool rejects the call. Any
			// other failure is the pool's too. Only the build on its own
			// instance decides what the caller is told.
			if (!isIsolateResourceLimitReset(error)) {
				console.warn('execute-bundle-pool-call-failed', {
					slot,
					error: getErrorMessage(error),
				})
			}
			return null
		}
		const reply = readPooledExecuteBundleReply(answer)
		if (reply === null) {
			console.warn('execute-bundle-pool-unexpected-reply', { slot })
			return null
		}
		if (!reply.busy) return reply.outcome
	}
	return null
}

/** Null unless `answer` is a complete reply in the pool's protocol. */
function readPooledExecuteBundleReply(
	answer: unknown,
): PooledExecuteBundleReply | null {
	if (!isRecord(answer) || answer.pool !== executeBundlePoolProtocol) {
		return null
	}
	if (answer.busy === true) {
		return { pool: executeBundlePoolProtocol, busy: true }
	}
	const outcome = answer.outcome
	if (answer.busy !== false || !isRecord(outcome)) return null
	if (outcome.ok === true && isRecord(outcome.bundle)) {
		return answer as PooledExecuteBundleReply
	}
	if (
		outcome.ok === false &&
		typeof outcome.name === 'string' &&
		typeof outcome.message === 'string' &&
		typeof outcome.callerError === 'boolean'
	) {
		return answer as PooledExecuteBundleReply
	}
	return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

function isIsolateResourceLimitReset(error: unknown) {
	return errorCauseChainIncludes(
		error,
		isDurableObjectIsolateResourceLimitResetMessage,
	)
}

function isolatedExecuteBundleStub(env: Env, instanceName: string) {
	return env.REPO_SESSION.get(
		env.REPO_SESSION.idFromName(instanceName),
	) as unknown as IsolatedExecuteBundleStub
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
const poolFlagReadTimeoutMs = 2_000
const poolFlagCacheLimit = 2_000
const poolFlagCache = new Map<string, { enabled: boolean; expiresAt: number }>()

/**
 * Whether this org's builds try the pool. Each isolate caches settled answers
 * for 30 seconds unless evicted; concurrent misses can read separately. An
 * off result, a failed read, or a read that exceeds `poolFlagReadTimeoutMs`
 * routes builds to the instance named for their source. A global row that is
 * off turns the pool off for every org.
 */
async function executeWarmBundlerPoolEnabled(env: Env, ownerId: OwnerId) {
	const now = Date.now()
	const cached = poolFlagCache.get(ownerId)
	if (cached && now < cached.expiresAt) return cached.enabled
	let enabled = false
	const db = env.APP_DB
	if (db) {
		try {
			enabled = await withDeadline(
				{
					label: 'd1.execute_warm_bundler_pool_flag',
					timeoutMs: poolFlagReadTimeoutMs,
				},
				() =>
					isOrgRoutingFeatureEnabled(
						db,
						executeWarmBundlerPoolFlagKey,
						ownerId,
					),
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
 * The build side of one isolate. `buildsRunning` counts every build that has
 * started here and not yet settled, whichever instance it runs for, because
 * instances of one class can share an isolate. No timer lowers it: a build
 * that never settles keeps the isolate refusing pool builds until the isolate
 * is replaced, and those builds run on the instances named for their source.
 */
export function createExecuteBundleBuildIsolate() {
	let buildsRunning = 0

	async function build(
		env: Env,
		request: IsolatedExecuteBundleRequest,
	): Promise<IsolatedExecuteBundleOutcome> {
		// Before the first await, so admission below never sees a stale count.
		buildsRunning += 1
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
			buildsRunning -= 1
		}
	}

	return {
		build,
		/** Runs the build only when this isolate runs no other; else `busy`. */
		async buildPooled(
			env: Env,
			request: IsolatedExecuteBundleRequest,
		): Promise<PooledExecuteBundleReply> {
			if (buildsRunning > 0) {
				return { pool: executeBundlePoolProtocol, busy: true }
			}
			return {
				pool: executeBundlePoolProtocol,
				busy: false,
				outcome: await build(env, request),
			}
		},
	}
}

const thisIsolate = createExecuteBundleBuildIsolate()

/** The isolate side of {@link buildExecuteModuleBundle}. Runs in `RepoSession`. */
export async function runIsolatedExecuteBundleBuild(
	env: Env,
	request: IsolatedExecuteBundleRequest,
): Promise<IsolatedExecuteBundleOutcome> {
	return await thisIsolate.build(env, request)
}

/** The pool instance side of {@link buildExecuteModuleBundle}. Runs in `RepoSession`. */
export async function runPooledExecuteBundleBuild(
	env: Env,
	request: IsolatedExecuteBundleRequest,
): Promise<PooledExecuteBundleReply> {
	return await thisIsolate.buildPooled(env, request)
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
