/**
 * Publish and `kody dev check` check package declarations through
 * `runRepoChecks` (ADR 0089). Proven gaps in an app's entry closure fail the
 * check; library and uncertain app findings are advisory.
 */
import { builtinCapabilityNames } from '#mcp/capabilities/builtin-capability-names.generated.ts'
import {
	listScannableModulePaths,
	parseModule,
} from '#worker/credentials/module-placeholder-scan.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	collectModuleKodyCalls,
	needsCapabilityDeclaration,
} from '#worker/package-codemods/codemods/0017-detect-package-app-visitor-authority.ts'
import {
	type ClosurePackageLoader,
	scanPackageAppImportClosure,
} from '#worker/package-codemods/package-app-capability-closure.ts'
import {
	type AuthoredPackageJson,
	isPackageCapabilityDeclarationName,
} from '#worker/package-registry/types.ts'
import { listAuthoredPackageAppViews } from '#worker/package-registry/manifest.ts'
import { collectAppEntryReachableFiles } from '#worker/package-runtime/app-entry-import-graph.ts'
import type { ModuleImportNodesCache } from '#worker/package-runtime/import-specifiers.ts'
import { declaredCapabilitiesOf } from '#worker/package-runtime/package-app-effective-capabilities.ts'

type CapabilityDeclarationFinding =
	| { kind: 'undeclared'; path: string; names: Array<string> }
	| { kind: 'unverifiable'; path: string; calls: number }
	| { kind: 'closure-undeclared'; names: Array<string> }
	| { kind: 'closure-unverifiable'; calls: number }
	| { kind: 'closure-unresolved'; imports: number }
	| { kind: 'closure-computed-imports'; imports: number }
	| { kind: 'closure-timeout' }

/** Publish waits at most this long for the closure walk. */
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

function readManifestMetaFromFiles(sourceFiles: Record<string, string>): {
	name: string
	exports?: AuthoredPackageJson['exports']
} {
	const raw = sourceFiles['package.json']
	if (typeof raw !== 'string') return { name: '' }
	try {
		const parsed = JSON.parse(raw) as {
			name?: unknown
			exports?: AuthoredPackageJson['exports']
		}
		return {
			name: typeof parsed?.name === 'string' ? parsed.name : '',
			exports:
				parsed?.exports && typeof parsed.exports === 'object'
					? parsed.exports
					: undefined,
		}
	} catch {
		return { name: '' }
	}
}

export async function findCapabilityDeclarationGaps(input: {
	manifest: Pick<AuthoredPackageJson, 'kody'> & {
		name?: string
		exports?: AuthoredPackageJson['exports']
	}
	sourceFiles: Record<string, string>
	importNodesCache?: ModuleImportNodesCache
}): Promise<Array<CapabilityDeclarationFinding>> {
	const views = listAuthoredPackageAppViews(input.manifest)
	if (views.length <= 1) return await findAppCapabilityDeclarationGaps(input)
	// Each app is held to its own declaration: one app declaring a capability
	// does not cover another app's call.
	const findings = new Map<string, CapabilityDeclarationFinding>()
	for (const view of views) {
		const appFindings = await findAppCapabilityDeclarationGaps({
			...input,
			manifest: { ...input.manifest, kody: view.manifest.kody },
		})
		for (const finding of appFindings) {
			findings.set(JSON.stringify(finding), finding)
		}
	}
	return [...findings.values()]
}

async function findAppCapabilityDeclarationGaps(input: {
	manifest: Pick<AuthoredPackageJson, 'kody'> & {
		name?: string
		exports?: AuthoredPackageJson['exports']
	}
	sourceFiles: Record<string, string>
	importNodesCache?: ModuleImportNodesCache
}): Promise<Array<CapabilityDeclarationFinding>> {
	const declared = declaredPackageCapabilities(input.manifest)
	const findings: Array<CapabilityDeclarationFinding> = []
	const fromPackageJson = readManifestMetaFromFiles(input.sourceFiles)
	const appReachable = await collectAppEntryReachableFiles({
		files: input.sourceFiles,
		importNodesCache: input.importNodesCache,
		manifest: {
			name: input.manifest.name || fromPackageJson.name,
			kody: input.manifest.kody,
			exports: input.manifest.exports ?? fromPackageJson.exports,
		},
	})
	const filesToScan = appReachable
		? appReachable.reachableFiles
		: input.sourceFiles
	const pathsToScan = appReachable
		? Object.keys(appReachable.reachableFiles)
				.filter((path) => /\.(?:[cm]?[jt]sx?)$/i.test(path))
				.sort()
		: (await listScannableModulePaths(filesToScan)).sort()
	for (const path of pathsToScan) {
		const source = filesToScan[path]
		if (typeof source !== 'string') continue
		const parsed = await parseModule(source, path)
		if (!parsed) continue
		const calls = collectModuleKodyCalls(parsed)
		const undeclared = [...calls.names]
			.filter((name) => needsCapabilityDeclaration(name) && !declared.has(name))
			.sort()
		if (undeclared.length > 0) {
			findings.push({ kind: 'undeclared', path, names: undeclared })
		}
		// A computed name is always uncertain for an app. Preserve the
		// advisory policy for libraries with nonempty declarations.
		const unverifiable = calls.computedCalls + calls.mcpCalls
		if (unverifiable > 0 && (appReachable || declared.size === 0)) {
			findings.push({ kind: 'unverifiable', path, calls: unverifiable })
		}
	}
	return findings
}

/**
 * The package's own declaration plus the declarations of every package its
 * static imports reach (ADR 0089), and the closure calls that set does not
 * cover. A new app publish unions the same declarations at runtime.
 */
export async function computeCapabilityClosure(input: {
	manifest: Pick<AuthoredPackageJson, 'kody' | 'name'>
	sourceFiles: Record<string, string>
	loadPackage: ClosurePackageLoader
	importNodesCache?: ModuleImportNodesCache
}) {
	const selfId = `self:${input.manifest.name}`
	const own = declaredPackageCapabilities(input.manifest)
	const imported = new Set<string>()
	const closure = await scanPackageAppImportClosure({
		appPackageId: selfId,
		appFiles: input.sourceFiles,
		manifest: input.manifest,
		importNodesCache: input.importNodesCache,
		loadPackage: async (packageName) => {
			if (packageName === input.manifest.name) {
				return {
					id: selfId,
					files: {},
					manifest: input.manifest as AuthoredPackageJson,
				}
			}
			const loaded = await input.loadPackage(packageName)
			if (loaded) {
				for (const name of declaredPackageCapabilities(loaded.manifest)) {
					imported.add(name)
				}
			}
			return loaded
		},
	})
	const effective = new Set([...own, ...imported])
	const needed = closure.names.filter(needsCapabilityDeclaration)
	return {
		effective: [...effective].sort(),
		uncovered: needed.filter((name) => !effective.has(name)).sort(),
		unverifiable:
			input.manifest.kody.app || effective.size === 0
				? closure.computedCalls + closure.mcpCalls
				: 0,
		unresolvedImports: closure.unresolvedImports,
		computedImports: closure.computedImports,
	}
}

async function findClosureGaps(input: {
	manifest: Pick<AuthoredPackageJson, 'kody' | 'name'>
	sourceFiles: Record<string, string>
	loadPackage: ClosurePackageLoader
	importNodesCache?: ModuleImportNodesCache
}) {
	const closure = await computeCapabilityClosure(input)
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
	if (closure.computedImports > 0) {
		findings.push({
			kind: 'closure-computed-imports',
			imports: closure.computedImports,
		})
	}
	return { findings, effective: new Set(closure.effective) }
}

/** What an unchecked import costs an app at publish (ADR 0089). */
const withheldProfileGrants =
	"Until the scan is certain, publish withholds this app's profile grants unless an owner has approved its access."

function formatFinding(
	finding: CapabilityDeclarationFinding,
	isApp: boolean,
	isUnknown: (name: string) => boolean,
) {
	const profile = isApp ? ` ${withheldProfileGrants}` : ''
	const mcpSyntax = isApp
		? ' For MCP tools, use `kody.mcp.<server>.$tools.<tool>()` with literal names instead of a flat `kody["mcp:…"]` call.'
		: ''
	if (finding.kind === 'undeclared' || finding.kind === 'closure-undeclared') {
		const subject =
			finding.kind === 'undeclared'
				? `\`${finding.path}\` calls`
				: 'Imported packages call'
		const names = (unknown: boolean) =>
			finding.names
				.filter((name) => isUnknown(name) === unknown)
				.map((name) => `\`${name}\``)
				.join(', ')
		const undeclared = names(false)
		const unknown = names(true)
		const gap =
			finding.kind === 'undeclared'
				? 'which the package does not declare.'
				: "which this package's declaration does not cover."
		return [
			undeclared && `- ${subject} ${undeclared}, ${gap}`,
			unknown &&
				`- ${subject} unknown capability name(s) ${unknown}. Correct or remove these calls; declaring these names will not make them available.`,
		]
			.filter(Boolean)
			.join('\n')
	}
	if (finding.kind === 'closure-unverifiable') {
		return `- Imported packages pick ${finding.calls} capability name(s) at run time or use unsupported MCP call syntax, so these calls were not verified.${mcpSyntax}`
	}
	if (finding.kind === 'closure-unresolved') {
		return `- ${finding.imports} import(s) of other packages could not be resolved statically, so the capabilities they need were not checked.${profile}`
	}
	if (finding.kind === 'closure-computed-imports') {
		return `- This package's own files have ${finding.imports} import(s) that cannot be followed statically (a computed \`import()\` or a file that does not parse), so what they load was not checked.${profile}`
	}
	if (finding.kind === 'closure-timeout') {
		return `- Imported packages were not checked: walking the import closure took too long.${profile}`
	}
	return `- \`${finding.path}\` picks ${finding.calls} capability name(s) at run time or uses unsupported MCP call syntax, so these calls were not verified.${mcpSyntax}`
}

type CapabilityDeclarationCheckInput = {
	manifest: Pick<AuthoredPackageJson, 'kody' | 'name'>
	sourceFiles: Record<string, string>
	/** Without one (offline checks) only the package's own modules are read. */
	loadPackage?: ClosurePackageLoader
	/** Codemods check the transformed source without authoring enforcement. */
	enforceAppCapabilities?: boolean
	closureBudgetMs?: number
	importNodesCache?: ModuleImportNodesCache
}

/** One app's findings, judged against that app's own declaration. */
async function collectAppCapabilityDeclarationFindings(
	input: CapabilityDeclarationCheckInput,
) {
	const importNodesCache = input.importNodesCache ?? new Map()
	let findings = await findAppCapabilityDeclarationGaps({
		...input,
		importNodesCache,
	})
	const isApp = Boolean(input.manifest.kody.app)
	const enforceAppCapabilities = isApp && input.enforceAppCapabilities !== false
	let complete = false
	if (input.loadPackage || enforceAppCapabilities) {
		const budgetMs = input.closureBudgetMs ?? closureBudgetMs
		const deadline = Date.now() + budgetMs
		const loadPackage = input.loadPackage ?? (async () => null)
		let overBudget = false
		// Past the deadline, stop loading packages; a failed load counts as an
		// unresolved import instead of discarding what was already found.
		const boundedLoader: ClosurePackageLoader = async (packageName) => {
			if (overBudget || Date.now() > deadline) {
				overBudget = true
				return null
			}
			try {
				return await loadPackage(packageName)
			} catch (error) {
				reportHandledError(
					'build-capability-declaration-check-load-package',
					error,
				)
				return null
			}
		}
		let timer: ReturnType<typeof setTimeout> | undefined
		const timedOut = new Promise<'timeout'>((resolve) => {
			timer = setTimeout(() => {
				overBudget = true
				resolve('timeout')
			}, budgetMs)
		})
		try {
			const closure = await Promise.race([
				findClosureGaps({
					...input,
					loadPackage: boundedLoader,
					importNodesCache,
				}),
				timedOut,
			])
			if (closure !== 'timeout') {
				complete =
					!overBudget &&
					!closure.findings.some(
						(finding) =>
							finding.kind === 'closure-unresolved' ||
							finding.kind === 'closure-computed-imports',
					)
				if (isApp) {
					findings = findings.flatMap<CapabilityDeclarationFinding>(
						(finding) => {
							if (finding.kind !== 'undeclared') return [finding]
							const names = finding.names.filter(
								(name) => !closure.effective.has(name),
							)
							return names.length ? [{ ...finding, names }] : []
						},
					)
				}
				findings.push(...closure.findings)
			}
			if (closure === 'timeout' || overBudget) {
				findings.push({ kind: 'closure-timeout' })
			}
		} catch (error) {
			reportHandledError('build-capability-declaration-check-closure', error)
			findings.push({ kind: 'closure-unresolved', imports: 1 })
		} finally {
			clearTimeout(timer)
		}
	}
	// An app fails on its own complete closure; a sibling whose closure could
	// not be completed stays advisory without excusing this one.
	const failed =
		enforceAppCapabilities &&
		complete &&
		findings.some(
			(finding) =>
				finding.kind === 'undeclared' || finding.kind === 'closure-undeclared',
		)
	return { findings, isApp, failed }
}

export async function buildCapabilityDeclarationCheck(
	input: CapabilityDeclarationCheckInput,
) {
	const importNodesCache = input.importNodesCache ?? new Map()
	const views = listAuthoredPackageAppViews(input.manifest)
	// Each app is checked on its own, closure included, so one app's
	// declaration never covers another app's call.
	const results = await Promise.all(
		(views.length > 1
			? views.map((view) => ({
					...input.manifest,
					kody: view.manifest.kody,
				}))
			: [input.manifest]
		).map((manifest) =>
			collectAppCapabilityDeclarationFindings({
				...input,
				manifest,
				importNodesCache,
			}),
		),
	)
	const findings = [
		...new Map(
			results
				.flatMap((result) => result.findings)
				.map((finding) => [JSON.stringify(finding), finding]),
		).values(),
	]
	const isApp = results.some((result) => result.isApp)
	if (findings.length === 0) return null
	const failed = results.some((result) => result.failed)
	const list = isApp ? '`kody.app.capabilities`' : '`kody.capabilities`'
	const isUnknown = (name: string) =>
		failed &&
		!builtinCapabilityNames.has(name) &&
		!(name.startsWith('mcp:') && isPackageCapabilityDeclarationName(name))
	return {
		kind: 'capabilities' as const,
		ok: !failed,
		message: [
			failed
				? 'App entry closure calls capabilities that its declarations do not cover.'
				: 'Warning: capability declarations could not be verified.',
			...findings.map((finding) => formatFinding(finding, isApp, isUnknown)),
			`Declare supported capabilities this package calls in ${list} (ADR 0089).`,
		].join('\n'),
	}
}
