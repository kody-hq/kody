// effect-edge: scanPackageAppImportClosure loadPackage callback requires Promise
/**
 * Warn-only publish check that a package declares the Kody capabilities its
 * own modules call (ADR 0089). Publish and `kody dev check` both run it through
 * `runRepoChecks`. It never fails a check until the rollout switch flips.
 * With a package loader it also walks the static import closure.
 */
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import {
	listScannableModulePaths,
	parseModule,
} from '#worker/credentials/module-placeholder-scan.ts'
import {
	collectModuleKodyCalls,
	needsCapabilityDeclaration,
} from '#worker/package-codemods/codemods/0017-detect-package-app-visitor-authority.ts'
import {
	type ClosurePackageLoader,
	scanPackageAppImportClosure,
} from '#worker/package-codemods/package-app-capability-closure.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { declaredCapabilitiesOf } from '#worker/package-runtime/package-app-effective-capabilities.ts'

type CapabilityDeclarationFinding =
	| { kind: 'undeclared'; path: string; names: Array<string> }
	| { kind: 'unverifiable'; path: string; calls: number }
	| { kind: 'closure-undeclared'; names: Array<string> }
	| { kind: 'closure-unverifiable'; calls: number }
	| { kind: 'closure-unresolved'; imports: number }
	| { kind: 'closure-timeout' }

/** Publish waits at most this long for the closure walk; it never blocks. */
const closureBudgetMs = 5_000

/**
 * Declared capabilities for this package's own modules: `kody.app.capabilities`
 * for an app, else `kody.capabilities` (see `declaredCapabilitiesOf`). Never
 * both.
 */
export function declaredPackageCapabilities(
	manifest: Pick<AuthoredPackageJson, 'kody'>,
) {
	// Package-app authority checks only `kody.app.capabilities`, so an app's
	// own calls count as declared only there.
	return new Set(declaredCapabilitiesOf(manifest))
}

export const findCapabilityDeclarationGaps = Effect.fn(
	'repo.findCapabilityDeclarationGaps',
)(function* (input: {
	manifest: Pick<AuthoredPackageJson, 'kody'>
	sourceFiles: Record<string, string>
}): Effect.fn.Return<Array<CapabilityDeclarationFinding>, unknown> {
	const declared = declaredPackageCapabilities(input.manifest)
	const findings: Array<CapabilityDeclarationFinding> = []
	const paths = (yield* legacy('credentials.listScannableModulePaths', () =>
		listScannableModulePaths(input.sourceFiles),
	)).sort()
	for (const path of paths) {
		const source = input.sourceFiles[path]
		if (typeof source !== 'string') continue
		const parsed = yield* legacy('credentials.parseModule', () =>
			parseModule(source),
		)
		if (!parsed) continue
		const calls = collectModuleKodyCalls(parsed)
		const undeclared = [...calls.names]
			.filter((name) => needsCapabilityDeclaration(name) && !declared.has(name))
			.sort()
		if (undeclared.length > 0) {
			findings.push({ kind: 'undeclared', path, names: undeclared })
		}
		// A name picked at run time is covered once the package declares
		// something: the runtime still caps it to that list.
		const unverifiable = calls.computedCalls + calls.mcpCalls
		if (unverifiable > 0 && declared.size === 0) {
			findings.push({ kind: 'unverifiable', path, calls: unverifiable })
		}
	}
	return findings
})

/**
 * The package's own declaration plus the declarations of every package its
 * static imports reach (ADR 0089), and the closure calls that set does not
 * cover. For an app, this check still asks `kody.app.capabilities` to list
 * imported needs. The running app already unions bundled dependency
 * declarations (`effectivePackageAppCapabilities`); older bundles that never
 * recorded those declarations still use the app's list alone.
 */
export const computeCapabilityClosure = Effect.fn(
	'repo.computeCapabilityClosure',
)(function* (input: {
	manifest: Pick<AuthoredPackageJson, 'kody' | 'name'>
	sourceFiles: Record<string, string>
	loadPackage: ClosurePackageLoader
}) {
	const selfId = `self:${input.manifest.name}`
	const own = declaredPackageCapabilities(input.manifest)
	const imported = new Set<string>()
	const closure = yield* legacy(
		'package-codemods.scanPackageAppImportClosure',
		() =>
			scanPackageAppImportClosure({
				appPackageId: selfId,
				appFiles: input.sourceFiles,
				loadPackage: (packageName) =>
					runEdge(
						Effect.gen(function* () {
							if (packageName === input.manifest.name) {
								return {
									id: selfId,
									files: {},
									manifest: input.manifest as AuthoredPackageJson,
								}
							}
							const loaded = yield* legacy(
								'repo.capabilityClosure.loadPackage',
								() => input.loadPackage(packageName),
							)
							if (loaded) {
								for (const name of declaredPackageCapabilities(
									loaded.manifest,
								)) {
									imported.add(name)
								}
							}
							return loaded
						}),
					),
			}),
	)
	const effective = new Set([...own, ...imported])
	const covering = input.manifest.kody.app ? own : effective
	const needed = new Set([
		...closure.names.filter(needsCapabilityDeclaration),
		...(input.manifest.kody.app ? imported : []),
	])
	return {
		effective: [...effective].sort(),
		uncovered: [...needed].filter((name) => !covering.has(name)).sort(),
		unverifiable:
			covering.size === 0 ? closure.computedCalls + closure.mcpCalls : 0,
		unresolvedImports: closure.unresolvedImports,
	}
})

const findClosureGaps = Effect.fn('repo.findClosureGaps')(function* (input: {
	manifest: Pick<AuthoredPackageJson, 'kody' | 'name'>
	sourceFiles: Record<string, string>
	loadPackage: ClosurePackageLoader
}): Effect.fn.Return<Array<CapabilityDeclarationFinding>, unknown> {
	const closure = yield* computeCapabilityClosure(input)
	const findings: Array<CapabilityDeclarationFinding> = []
	if (closure.uncovered.length > 0) {
		findings.push({ kind: 'closure-undeclared', names: closure.uncovered })
	}
	if (closure.unverifiable > 0) {
		findings.push({
			kind: 'closure-unverifiable',
			calls: closure.unverifiable,
		})
	}
	if (closure.unresolvedImports > 0) {
		findings.push({
			kind: 'closure-unresolved',
			imports: closure.unresolvedImports,
		})
	}
	return findings
})

function formatFinding(finding: CapabilityDeclarationFinding) {
	if (finding.kind === 'undeclared') {
		const names = finding.names.map((name) => `\`${name}\``).join(', ')
		return `- \`${finding.path}\` calls ${names}, which the package does not declare.`
	}
	if (finding.kind === 'closure-undeclared') {
		const names = finding.names.map((name) => `\`${name}\``).join(', ')
		return `- Imported packages call ${names}, which this package's declaration does not cover.`
	}
	if (finding.kind === 'closure-unverifiable') {
		return `- Imported packages pick ${finding.calls} capability name(s) at run time, and this package declares no capabilities that could cover them.`
	}
	if (finding.kind === 'closure-unresolved') {
		return `- ${finding.imports} import(s) of other packages could not be resolved statically, so the capabilities they need were not checked.`
	}
	if (finding.kind === 'closure-timeout') {
		return '- Imported packages were not checked: walking the import closure took too long.'
	}
	return `- \`${finding.path}\` picks ${finding.calls} capability name(s) at run time (a computed \`kody[...]\` call or \`kody.mcp\`), and the package declares no capabilities that could cover them.`
}

export const buildCapabilityDeclarationCheck = Effect.fn(
	'repo.buildCapabilityDeclarationCheck',
)(function* (input: {
	manifest: Pick<AuthoredPackageJson, 'kody' | 'name'>
	sourceFiles: Record<string, string>
	/** Without one (offline checks) only the package's own modules are read. */
	loadPackage?: ClosurePackageLoader
	closureBudgetMs?: number
}) {
	const findings = yield* findCapabilityDeclarationGaps(input)
	if (input.loadPackage) {
		const budgetMs = input.closureBudgetMs ?? closureBudgetMs
		const startedAt = yield* Clock.currentTimeMillis
		const deadline = startedAt + budgetMs
		const loadPackage = input.loadPackage
		let overBudget = false
		// Past the deadline, stop loading packages; a failed load counts as an
		// unresolved import instead of discarding what was already found.
		const boundedLoader: ClosurePackageLoader = (packageName) =>
			runEdge(
				Effect.gen(function* () {
					const now = yield* Clock.currentTimeMillis
					if (overBudget || now > deadline) {
						overBudget = true
						return null
					}
					return yield* legacy('repo.capabilityClosure.loadPackage', () =>
						loadPackage(packageName),
					).pipe(Effect.catch(() => Effect.succeed(null)))
				}),
			)
		const closureResult = yield* findClosureGaps({
			...input,
			loadPackage: boundedLoader,
		}).pipe(
			Effect.timeoutOption(Duration.millis(budgetMs)),
			Effect.catch(() =>
				Effect.succeed(
					Option.some<Array<CapabilityDeclarationFinding>>([
						{ kind: 'closure-unresolved', imports: 1 },
					]),
				),
			),
		)
		if (Option.isSome(closureResult)) {
			findings.push(...closureResult.value)
		} else {
			overBudget = true
		}
		if (Option.isNone(closureResult) || overBudget) {
			findings.push({ kind: 'closure-timeout' })
		}
	}
	if (findings.length === 0) return null
	const list = input.manifest.kody.app
		? '`kody.app.capabilities`'
		: '`kody.capabilities`'
	return {
		kind: 'capabilities' as const,
		ok: true,
		message: [
			'Warning (does not fail publish yet): capability declarations are incomplete.',
			...findings.map(formatFinding),
			`Add each capability these modules and their imports call to ${list}. Apps that import this package will need them, and publish will start failing on these once the rollout switch flips (ADR 0089).`,
		].join('\n'),
	}
})
