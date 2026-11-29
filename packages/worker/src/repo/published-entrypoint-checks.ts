import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import { hasTopLevelDefaultExport } from '#worker/module-source.ts'
import { repoBackedModuleEntrypointExportErrorMessage } from './repo-kody-execution.ts'

function readSourceFile(sourceFiles: Record<string, string>, path: string) {
	return sourceFiles[path] ?? sourceFiles[path.replace(/^\.\//, '')] ?? null
}

/**
 * Paths whose source is present and has no top-level default export. Parse
 * failures and empty sources are treated as missing. Awaits the lazy Babel
 * parse.
 */
export const collectEntrypointsMissingDefaultExport = Effect.fn(
	'published-entrypoint-checks.collectEntrypointsMissingDefaultExport',
)(function* (input: {
	snapshot: { read(path: string): string | null }
	targets: ReadonlyArray<{ path: string }>
}) {
	const paths = [...new Set(input.targets.map((target) => target.path))]
	const missing = yield* Effect.forEach(
		paths,
		(path) =>
			Effect.gen(function* () {
				const source = input.snapshot.read(path)
				return (
					source != null &&
					!(yield* legacy('hasTopLevelDefaultExport', () =>
						hasTopLevelDefaultExport(source),
					))
				)
			}),
		{ concurrency: 'unbounded' },
	)
	return paths.filter((_, index) => missing[index])
})

export function formatMissingDefaultExportMessage(
	paths: ReadonlyArray<string>,
) {
	return `${repoBackedModuleEntrypointExportErrorMessage} Missing default export in: ${paths
		.map((path) => `"${path}"`)
		.join(', ')}.`
}

/**
 * Structural preconditions for rebuilding an already-published runtime
 * entrypoint (export, subscription handler, or job) at invocation time.
 * Async because it awaits the lazy Babel parse (`hasTopLevelDefaultExport`).
 *
 * Invocation deliberately does NOT typecheck. Publish (and `kody dev check`,
 * which runs the same server checks) is the only authoring gate, so an
 * invocation can never fail on a check that publish did not run: a rebuild
 * re-bundles exactly the source publish accepted. Type-level contracts such
 * as `(params?: Record<string, unknown>) => unknown` have no runtime effect
 * (the runtime always passes a params object), so enforcing them only here
 * broke published packages retroactively.
 *
 * What remains are conditions under which execution would fail anyway: the
 * entrypoint must exist in the published snapshot and must have a default
 * export. Reporting them here gives a clear message instead of a bundler or
 * "default is not a function" failure.
 */
export const checkPublishedEntrypointsForRebuild = Effect.fn(
	'published-entrypoint-checks.checkPublishedEntrypointsForRebuild',
)(function* (input: {
	sourceFiles: Record<string, string>
	entryPoints: ReadonlyArray<{ path: string }>
}): Effect.fn.Return<{ ok: true } | { ok: false; message: string }, unknown> {
	const missingEntryPoints = input.entryPoints
		.map((target) => target.path)
		.filter((path) => readSourceFile(input.sourceFiles, path) == null)
	if (missingEntryPoints.length > 0) {
		return {
			ok: false,
			message: `Package runtime entrypoint(s) are missing from the published source snapshot: ${missingEntryPoints
				.map((path) => `"${path}"`)
				.join(', ')}. Republish the package to restore them.`,
		}
	}
	const missingDefaultExports = yield* collectEntrypointsMissingDefaultExport({
		snapshot: { read: (path) => readSourceFile(input.sourceFiles, path) },
		targets: input.entryPoints,
	})
	if (missingDefaultExports.length > 0) {
		return {
			ok: false,
			message: formatMissingDefaultExportMessage(missingDefaultExports),
		}
	}
	return { ok: true }
})
