// effect-edge: request permission callback must resolve under the request's async context
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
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
import { isMcpCallerError, McpCallerError } from '#mcp/caller-error.ts'
import { executeBundleResourceLimitMessage } from '#mcp/execute-bundle-limit-messages.ts'
import { isDurableObjectIsolateResourceLimitResetMessage } from '#worker/sentry-options.ts'
import {
	collectLiteralImportSpecifiers,
	getBarePackageNameFromSpecifier,
} from './import-specifiers.ts'
import { packageSpecifierPrefix } from './package-import-resolution.ts'
import { buildKodyModuleBundle } from './module-graph.ts'
import type { RuntimeBundle } from './runtime-bundle-types.ts'

export class ExecuteBundleResourceLimitError extends McpCallerError {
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

type IsolatedExecuteBundleStub = {
	buildIsolatedExecuteBundle(
		input: IsolatedExecuteBundleRequest,
	): Promise<IsolatedExecuteBundleOutcome>
}

/**
 * True when bundling loads code Kody does not ship in the runtime: a saved
 * package or an npm package. `kody:runtime` and relative imports cost nothing.
 */
const importsPackages = Effect.fn('isolated-execute-bundle.importsPackages')(
	function* (code: string) {
		if (!code.includes('import') && !code.includes('from')) return false
		return (yield* collectLiteralImportSpecifiers(code)).some(
			(specifier) =>
				specifier.startsWith(packageSpecifierPrefix) ||
				getBarePackageNameFromSpecifier(specifier) != null,
		)
	},
)

/**
 * Bundle an ad hoc execute module. A module with no package imports is built
 * here; any other module is bundled in a throwaway isolate.
 */
export const buildExecuteModuleBundle = Effect.fn(
	'isolated-execute-bundle.buildExecuteModuleBundle',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	code: string
	sourceFiles: Record<string, string>
	request: RequestContext | null
}) {
	if (!(yield* importsPackages(input.code))) {
		return yield* buildAdHocExecuteBundle(input.env, input)
	}
	// One org-namespaced instance per source keeps the build out of the
	// calling isolate, and a repeat of the same module reaches the instance
	// whose isolate already holds its bundle cache (a fresh id per build put
	// every call in a cold isolate). The instance never touches its storage.
	const stub = input.env.REPO_SESSION.get(
		input.env.REPO_SESSION.idFromName(
			yield* isolatedExecuteBundleInstanceName(input.userId, input.sourceFiles),
		),
	) as unknown as IsolatedExecuteBundleStub
	const result = yield* Effect.result(
		durableObject('repoSession.buildIsolatedExecuteBundle', () =>
			stub.buildIsolatedExecuteBundle({
				userId: input.userId,
				baseUrl: input.baseUrl,
				sourceFiles: input.sourceFiles,
				request: input.request,
			}),
		),
	)
	if (result._tag === 'Failure') {
		const error = outboundCause(result.failure)
		if (
			errorCauseChainIncludes(
				error,
				isDurableObjectIsolateResourceLimitResetMessage,
			)
		) {
			return yield* Effect.fail(
				new ExecuteBundleResourceLimitError({ cause: error }),
			)
		}
		return yield* Effect.fail(error)
	}
	const outcome = result.success
	if (outcome.ok) return outcome.bundle
	const error = outcome.callerError
		? new McpCallerError(outcome.message)
		: new Error(outcome.message)
	error.name = outcome.name
	return yield* Effect.fail(error)
})

/** `RepoSession` name for one org's build of one set of source files. */
export const isolatedExecuteBundleInstanceName = Effect.fn(
	'isolated-execute-bundle.isolatedExecuteBundleInstanceName',
)(function* (userId: OwnerId, sourceFiles: Record<string, string>) {
	const files = Object.keys(sourceFiles)
		.sort()
		.map((path) => [path, sourceFiles[path]])
	return `isolated-execute-bundle-${userId}-${yield* legacy('sha256Hex', () => sha256Hex(JSON.stringify(files)))}`
})

/** The isolate side of {@link buildExecuteModuleBundle}. Runs in `RepoSession`. */
export const runIsolatedExecuteBundleBuild = Effect.fn(
	'isolated-execute-bundle.runIsolatedExecuteBundleBuild',
)(function* (env: Env, request: IsolatedExecuteBundleRequest) {
	const result = yield* Effect.result(
		legacy('runWithRequestPermissions', () =>
			runWithRequestPermissions({ env, request: request.request }, () =>
				runEdge(buildAdHocExecuteBundle(env, request)),
			),
		),
	)
	if (result._tag === 'Failure') {
		const error = result.failure
		// Error classes do not survive the RPC boundary; carry what callers read.
		return {
			ok: false as const,
			name: error instanceof Error ? error.name : 'Error',
			message: getErrorMessage(error),
			callerError: isMcpCallerError(error),
		}
	}
	return { ok: true as const, bundle: result.success }
})

const buildAdHocExecuteBundle = Effect.fn(
	'isolated-execute-bundle.buildAdHocExecuteBundle',
)(function* (
	env: Env,
	input: {
		userId: OwnerId
		baseUrl: string
		sourceFiles: Record<string, string>
	},
) {
	return yield* buildKodyModuleBundle({
		env,
		baseUrl: input.baseUrl,
		userId: input.userId,
		sourceFiles: input.sourceFiles,
		entryPoint: executeModuleEntryFile,
		reuseCachedBundle: true,
		bundleContext: 'ad-hoc-execute',
		attachPublishedArtifacts: true,
	})
})
