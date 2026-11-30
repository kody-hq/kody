import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import * as Effect from 'effect/Effect'
import type {
	PackageInvokeCheckResult,
	PackageInvokeContract,
	PackageInvokeInput,
} from '#mcp/run-kody-registry.ts'
import type { PackageExportProjection } from '#worker/package-registry/manifest.ts'
import { normalizeExportName } from './common.ts'
import {
	buildNormalizedPackageInvokeInput,
	parsePackageInvokeInput,
} from './input-parsing.ts'
import {
	ensureModuleArtifact,
	loadInvokeManifestBySourceId,
	resolvePackageModuleResolution,
	resolveSavedPackageBySpecifier,
} from './module-artifacts.ts'

function createPackageInvokeCheckFailure(input: {
	message: string
	problems: Array<string>
	contract?: Partial<PackageInvokeContract>
}): PackageInvokeCheckResult {
	return {
		ok: false,
		message: input.message,
		problems: input.problems,
		...(input.contract ? { contract: input.contract } : {}),
	}
}

function buildPackageInvokeCheckWarnings(input: {
	exportDetail: PackageExportProjection | null
	sourceLoadFailed: boolean
}) {
	const warnings = [
		'No machine-readable params schema is published for package exports; params were only validated as a JSON object.',
	]
	if (input.sourceLoadFailed) {
		warnings.push(
			'Source files could not be loaded for metadata extraction; description and type information may be incomplete.',
		)
	}
	if (!input.exportDetail?.typeDefinition) {
		warnings.push(
			'No function type definition was found for this export; callable shape could not be statically confirmed.',
		)
	}
	return warnings
}

/**
 * Everything the check phase already loaded that the invoke phase would
 * otherwise reload from D1/KV: the saved-package row, the current manifest,
 * the resolved module target, and the prepared bundle artifact.
 * Host invoke passes these straight into the invocation so one logical
 * call resolves its package exactly once.
 */
export type PackageInvokeCheckPreloads = {
	savedPackage: NonNullable<
		Effect.Success<ReturnType<typeof resolveSavedPackageBySpecifier>>
	>
	moduleArtifact: Effect.Success<ReturnType<typeof ensureModuleArtifact>>
}

export type PackageInvokeCheckOutcome = {
	result: PackageInvokeCheckResult
	preloads: PackageInvokeCheckPreloads | null
}

export type PackageInvokeCheckOperationName = 'packages.invoke'

export const checkPackageInvokeForRuntimeWithPreloads = Effect.fn(
	'package-invocations.invoke-check.checkPackageInvokeForRuntimeWithPreloads',
)(function* (input: {
	env: Env
	baseUrl: string
	operationName: PackageInvokeCheckOperationName
	userId: string
	rawInput: PackageInvokeInput
	callerKind?: 'package' | 'execute'
	callingPackageId?: string | null
}): Effect.fn.Return<PackageInvokeCheckOutcome, unknown> {
	const parsedAttempt = yield* Effect.try({
		try: () => parsePackageInvokeInput(input.rawInput, input.operationName),
		catch: toEffectError,
	}).pipe(
		Effect.map((value) => ({ ok: true as const, value })),
		Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
	)
	if (!parsedAttempt.ok) {
		const message = getErrorMessage(parsedAttempt.error)
		return {
			result: createPackageInvokeCheckFailure({
				message,
				problems: [message],
			}),
			preloads: null,
		}
	}
	const request = parsedAttempt.value
	const exportName = normalizeExportName(request.exportName)
	const invoke = buildNormalizedPackageInvokeInput({ request, exportName })
	const savedPackage = yield* resolveSavedPackageBySpecifier({
		db: input.env.APP_DB,
		userId: input.userId,
		specifier: request.specifier,
	})
	if (!savedPackage) {
		const message = `Kody package specifier ${JSON.stringify(request.specifier)} could not be resolved in this org. To use a package from another org, communityFork it into this org and import the copy.`
		return {
			result: createPackageInvokeCheckFailure({
				message,
				problems: [message],
				contract: { exportName },
			}),
			preloads: null,
		}
	}
	const packageContract = {
		packageId: savedPackage.id,
		kodyId: savedPackage.kodyId,
		name: savedPackage.name,
		sourceId: savedPackage.sourceId,
		exportName,
	}
	const manifestAttempt = yield* loadInvokeManifestBySourceId({
		env: input.env,
		userId: input.userId,
		sourceId: savedPackage.sourceId,
	}).pipe(
		Effect.map((value) => ({ ok: true as const, value })),
		Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
	)
	if (!manifestAttempt.ok) {
		const problem = `Could not load current package manifest: ${getErrorMessage(manifestAttempt.error)}`
		return {
			result: createPackageInvokeCheckFailure({
				message: problem,
				problems: [problem],
				contract: packageContract,
			}),
			preloads: null,
		}
	}
	const manifestResult = manifestAttempt.value
	const resolutionAttempt = yield* Effect.try({
		try: () =>
			resolvePackageModuleResolution({
				manifest: manifestResult.manifest,
				selector: {
					kind: 'export',
					exportName,
				},
			}),
		catch: toEffectError,
	}).pipe(
		Effect.map((value) => ({ ok: true as const, value })),
		Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
	)
	if (!resolutionAttempt.ok) {
		const problem = getErrorMessage(resolutionAttempt.error)
		return {
			result: createPackageInvokeCheckFailure({
				message: problem,
				problems: [problem],
				contract: {
					...packageContract,
					publishedCommit: manifestResult.source.published_commit ?? null,
				},
			}),
			preloads: null,
		}
	}
	const resolution = resolutionAttempt.value
	const artifactAttempt = yield* ensureModuleArtifact({
		env: input.env,
		baseUrl: input.baseUrl,
		packageManifest: manifestResult,
		resolution,
		savedPackage,
		selector: {
			kind: 'export',
			exportName,
		},
		userId: input.userId,
	}).pipe(
		Effect.map((value) => ({ ok: true as const, value })),
		Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
	)
	if (!artifactAttempt.ok) {
		const problem = `Export "${exportName}" could not be prepared for invocation: ${getErrorMessage(artifactAttempt.error)}`
		return {
			result: createPackageInvokeCheckFailure({
				message: problem,
				problems: [problem],
				contract: {
					...packageContract,
					publishedCommit: manifestResult.source.published_commit ?? null,
					runtimeTarget: resolution.entryPoint,
				},
			}),
			preloads: null,
		}
	}
	const moduleArtifact = artifactAttempt.value
	const preloads: PackageInvokeCheckPreloads = {
		savedPackage,
		moduleArtifact,
	}
	return {
		result: {
			ok: true,
			invoke,
			contract: {
				...packageContract,
				publishedCommit: manifestResult.source.published_commit ?? null,
				runtimeTarget: resolution.entryPoint,
				description: null,
				typeDefinition: null,
				warnings: buildPackageInvokeCheckWarnings({
					exportDetail: null,
					sourceLoadFailed: false,
				}),
			},
		},
		preloads,
	}
})
