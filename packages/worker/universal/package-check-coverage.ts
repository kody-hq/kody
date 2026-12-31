/**
 * Without a package tsconfig.json, publish checks only the callable
 * default-export contract. Existing packages were published without source
 * diagnostics and Kody's ambient types (`kody:runtime` results are `unknown`,
 * no Node built-in types) would fail most of them, so full source typecheck
 * is opted into by shipping the tsconfig the author's editor already uses.
 */
// These messages are part of retained check results, including results
// from before the Builds page. A policy can pass without running a compiler.
export const sourceFilesNotTypecheckedMessage =
	'Package source files, including package.json exports, are not typechecked: add a root tsconfig.json to typecheck every TypeScript file reachable from exports, jobs, and subscription handlers.'
export const noTypecheckTargetsMessage =
	'No package runtime entrypoint(s) to typecheck.'
export const noBundleTargetsMessage =
	'Package defines no app entry, exports, jobs, or subscriptions to bundle.'
export const noRuntimeArtifactsMessage =
	'No runtime artifacts to build: the package has no entry points.'
export const deferredBundleCheckMessage =
	'Bundle validation deferred to published artifact rebuild.'

export function checkCoverage(check: {
	kind: string
	ok: boolean
	message: string
}) {
	if (!check.ok) return 'failed'
	if (
		check.kind === 'typecheck' &&
		(check.message.startsWith(sourceFilesNotTypecheckedMessage) ||
			check.message.startsWith(noTypecheckTargetsMessage))
	)
		return 'skipped'
	if (check.kind === 'bundle') {
		if (
			check.message === noBundleTargetsMessage ||
			check.message === noRuntimeArtifactsMessage
		)
			return 'skipped'
		if (check.message === deferredBundleCheckMessage) return 'deferred'
	}
	return 'passed'
}
