import { findFetchBodiesMissingSecretResolution } from '#worker/credentials/fetch-body-secret-resolution.ts'
import {
	adoptScannableModulePlan,
	planScannableModules,
	ScannableModuleAstLimitError,
	scannableModuleIndex,
	type ScannableModulePlan,
	shareModulePasses,
} from '#worker/credentials/module-placeholder-scan.ts'
import {
	collectCredentialStampPasses,
	collectServerRuntimeModulePaths,
	type CredentialStampPasses,
	omitOversizedClientCredentialStampModules,
} from '#worker/credentials/credential-stamp.ts'
import {
	scanPackageCredentials,
	type PackageCredentialScan,
} from '#worker/credentials/credential-inventory-scan.ts'
import {
	collectStaticKodyPackageImportsFromFiles,
	isTypeDeclarationFilePath,
} from '#worker/package-runtime/static-kody-imports.ts'
import { detectLegacyCredentialPatternsCodemod } from '#worker/package-codemods/codemods/0010-detect-legacy-credential-patterns.ts'
import type { PackageCodemodFinding } from '#worker/package-codemods/types.ts'
import { credentialScanSizeLimitMessage } from './isolated-runner-limit-message.ts'
import type { IsolatedCheckPhaseOutcome } from './isolated-check-phases.ts'

/** Remove when: all deployed origins have dropped the legacy credential RPC phases. */
export type LegacyCredentialPhaseRequest =
	| {
			phase: 'credentials-plan'
			stagingKey: string
			userId: string
			/** Most syntax nodes the modules of one chunk hold. */
			maxChunkAstNodes: number
			stampOnly?: boolean
	  }
	| {
			phase: 'credentials-chunk'
			stagingKey: string
			userId: string
			chunk: CredentialTreeChunkRequest
	  }
	| {
			phase: 'credentials-stamp-imports'
			stagingKey: string
			userId: string
			paths: Array<string>
	  }

export type LegacyCredentialPhaseFields = {
	credentialPlan?: CredentialTreeScanPlan
	credentialChunkModules?: Array<CredentialTreeChunk>
	credentialDependencyNames?: Array<string>
}

export async function runLegacyCredentialPhase(
	input: LegacyCredentialPhaseRequest,
	sourceFiles: Record<string, string>,
): Promise<IsolatedCheckPhaseOutcome & LegacyCredentialPhaseFields> {
	switch (input.phase) {
		case 'credentials-plan':
			return {
				ok: true,
				message: '',
				credentialPlan: await planCredentialTreeScan(
					sourceFiles,
					input.maxChunkAstNodes,
					input.stampOnly,
				),
			}
		case 'credentials-chunk':
			return {
				ok: true,
				message: '',
				credentialChunkModules: await scanCredentialTreeChunkModules(
					sourceFiles,
					input.chunk,
				),
			}
		case 'credentials-stamp-imports': {
			const imports = await collectStaticKodyPackageImportsFromFiles(
				Object.fromEntries(
					input.paths.map((path) => [path, sourceFiles[path]!]),
				),
			)
			return {
				ok: true,
				message: '',
				credentialDependencyNames: [
					...new Set(imports.map((item) => item.packageName)),
				],
			}
		}
	}
}

const credentialScanMaxAstNodes = 450_000

const largestCredentialScanModulesShown = 5
const credentialScanTextEncoder = new TextEncoder()

/**
 * The failure message when the modules the credential scans walk hold more
 * than {@link credentialScanMaxAstNodes} syntax nodes, or null. Counting
 * stops at the limit, so an oversized tree is refused for the cost of one
 * partial parse instead of resetting the runner part way through the scans.
 */
async function credentialScanSizeLimitFailure(
	sourceFiles: Record<string, string>,
) {
	try {
		await scannableModuleIndex(sourceFiles, {
			maxAstNodes: credentialScanMaxAstNodes,
		})
		return null
	} catch (error) {
		if (!(error instanceof ScannableModuleAstLimitError)) throw error
		return credentialScanSizeLimitMessage({
			moduleCount: error.moduleCount,
			maxAstNodes: error.maxAstNodes,
			largest: [...error.modules]
				.sort((left, right) => right.astNodes - left.astNodes)
				.slice(0, largestCredentialScanModulesShown)
				.map(({ path }) => ({
					path,
					bytes: credentialScanTextEncoder.encode(sourceFiles[path]!)
						.byteLength,
				})),
		})
	}
}

/**
 * The modules one part of a credential scan reads: the walk's modules, plus
 * server-reachable modules the walk does not list (stamp view only).
 */
type CredentialTreeViewPlan = {
	modulePaths: Array<string>
	serverPaths: Array<string>
	/** Disjoint parts in sorted module order; never empty. */
	chunks: Array<ScannableModulePlan['visit']>
}

/**
 * How one tree is scanned. `stamp` is the tree without oversized modules no
 * server runtime root reaches, which the stamp seals; `full` is set only when some were left out, for the
 * findings that cover every module.
 */
type CredentialTreeScanPlan =
	| { sizeLimitMessage: string }
	| {
			stamp: CredentialTreeViewPlan
			full: CredentialTreeViewPlan | null
			dependencyChunks?: Array<Array<string>>
	  }

type CredentialTreeChunkRequest = {
	view: 'stamp' | 'full'
	modulePaths: Array<string>
	serverPaths: Array<string>
	visit: ScannableModulePlan['visit']
	/** Also list the fetch bodies the gateway would still scan. */
	fetchBodies: boolean
	/** A package.json to scan in place of the tree's own. */
	manifest?: string
}

type CredentialTreeChunk = {
	/** `stamp` view. */
	stamp: CredentialStampPasses | null
	/** `full` view. */
	full: {
		inventory: PackageCredentialScan
		legacyFindings: Array<PackageCodemodFinding>
	} | null
	fetchBodyHits: Array<{ path: string; line: number }>
}

/** A rough node count for a module the index did not parse. */
const sourceCharactersPerAstNode = 4

function splitCredentialScanUnits<Unit extends { astNodes: number }>(
	units: Array<Unit>,
	maxChunkAstNodes: number,
): Array<Array<Unit>> {
	const chunks: Array<Array<Unit>> = [[]]
	let chunkAstNodes = 0
	for (const unit of units) {
		const chunk = chunks.at(-1)!
		if (chunk.length > 0 && chunkAstNodes + unit.astNodes > maxChunkAstNodes) {
			chunks.push([unit])
			chunkAstNodes = unit.astNodes
		} else {
			chunk.push(unit)
			chunkAstNodes += unit.astNodes
		}
	}
	return chunks
}

async function planCredentialTreeView(
	files: Record<string, string>,
	serverPaths: ReadonlyArray<string>,
	maxChunkAstNodes: number,
): Promise<CredentialTreeViewPlan> {
	const plan = await planScannableModules(files)
	const listed = new Set(plan.modulePaths)
	const units = [
		...plan.visit,
		...serverPaths
			.filter((path) => !listed.has(path) && files[path] != null)
			.map((path) => ({
				path,
				astNodes: Math.ceil(files[path]!.length / sourceCharactersPerAstNode),
				constants: [],
			})),
	].sort((left, right) =>
		left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
	)
	return {
		modulePaths: plan.modulePaths,
		serverPaths: [...serverPaths],
		chunks: splitCredentialScanUnits(units, maxChunkAstNodes),
	}
}

/**
 * Plan the credential scan of `files`: refuse an oversized tree, else split
 * its modules into chunks of at most `maxChunkAstNodes` syntax nodes (one
 * module larger than that is a chunk of its own).
 */
async function planCredentialTreeScan(
	files: Record<string, string>,
	maxChunkAstNodes = Number.POSITIVE_INFINITY,
	stampOnly = false,
): Promise<CredentialTreeScanPlan> {
	if (!stampOnly) {
		const sizeLimitMessage = await credentialScanSizeLimitFailure(files)
		if (sizeLimitMessage) return { sizeLimitMessage }
	}
	const serverPaths = await collectServerRuntimeModulePaths(files)
	const stampFiles = omitOversizedClientCredentialStampModules(
		files,
		serverPaths,
	)
	const stamp = await planCredentialTreeView(
		stampFiles,
		[...serverPaths].sort(),
		maxChunkAstNodes,
	)
	if (stampOnly) {
		const astNodes = new Map(
			stamp.chunks.flat().map((unit) => [unit.path, unit.astNodes]),
		)
		const units = Object.keys(stampFiles)
			.filter(
				(path) => path !== 'package.json' && !isTypeDeclarationFilePath(path),
			)
			.map((path) => ({
				path,
				astNodes: Math.max(
					astNodes.get(path) ?? 0,
					Math.ceil(stampFiles[path]!.length / sourceCharactersPerAstNode),
				),
			}))
		return {
			stamp,
			full: null,
			dependencyChunks: splitCredentialScanUnits(units, maxChunkAstNodes).map(
				(chunk) => chunk.map((unit) => unit.path),
			),
		}
	}
	return {
		stamp,
		// The stamp scan left oversized client modules out, so the findings that
		// cover every module need their own walk of the full tree.
		full:
			stampFiles === files
				? null
				: await planCredentialTreeView(files, [], maxChunkAstNodes),
	}
}

/** The files a chunk's view walks; the same for every chunk of one view. */
function credentialTreeChunkViewFiles(
	files: Record<string, string>,
	request: CredentialTreeChunkRequest,
): Record<string, string> {
	const tree =
		request.manifest == null
			? files
			: { ...files, 'package.json': request.manifest }
	return request.view === 'stamp'
		? omitOversizedClientCredentialStampModules(
				tree,
				new Set(request.serverPaths),
			)
		: tree
}

async function scanCredentialTreeChunkView(
	viewFiles: Record<string, string>,
	request: CredentialTreeChunkRequest,
): Promise<CredentialTreeChunk> {
	adoptScannableModulePlan(viewFiles, {
		modulePaths: request.modulePaths,
		visit: request.visit,
	})
	const fetchBodyHits: CredentialTreeChunk['fetchBodyHits'] = []
	if (request.fetchBodies) {
		const listed = new Set(request.modulePaths)
		for (const { path } of request.visit) {
			const source = viewFiles[path]
			if (!listed.has(path) || typeof source !== 'string') continue
			for (const hit of findFetchBodiesMissingSecretResolution(source)) {
				fetchBodyHits.push({ path, line: hit.line })
			}
		}
	}
	if (request.view === 'stamp') {
		return {
			stamp: await collectCredentialStampPasses(
				viewFiles,
				new Set(request.serverPaths),
			),
			full: null,
			fetchBodyHits,
		}
	}
	const [inventory, legacyFindings] = await shareModulePasses(viewFiles, [
		() =>
			scanPackageCredentials({
				files: viewFiles,
				slots: undefined,
				sites: true,
			}),
		() =>
			detectLegacyCredentialPatternsCodemod.detect(viewFiles, {
				packageName: readPackageName(viewFiles),
			}),
	])
	return { stamp: null, full: { inventory, legacyFindings }, fetchBodyHits }
}

/**
 * Walk the modules of one chunk one at a time and answer each on its own,
 * in `request.visit` order. The parts merge into the same result as one
 * walk of the chunk, and each can be kept for the next scan of its module.
 */
async function scanCredentialTreeChunkModules(
	files: Record<string, string>,
	request: CredentialTreeChunkRequest,
): Promise<Array<CredentialTreeChunk>> {
	// Measured once: the stamp view encodes every large client module to
	// decide what it leaves out.
	const viewFiles = credentialTreeChunkViewFiles(files, request)
	const parts: Array<CredentialTreeChunk> = []
	for (const module of request.visit) {
		parts.push(
			await scanCredentialTreeChunkView(viewFiles, {
				...request,
				visit: [module],
			}),
		)
	}
	return parts
}

function readPackageName(sourceFiles: Record<string, string>) {
	try {
		const name: unknown = JSON.parse(sourceFiles['package.json'] ?? '').name
		return typeof name === 'string' ? name : ''
	} catch {
		return ''
	}
}
