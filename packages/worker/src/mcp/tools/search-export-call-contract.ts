/**
 * Inline package-export call contracts on high-confidence top ranked hits.
 *
 * Mirrors capability `attachTopCapabilityCallShapes`: agents get import path
 * + signature/types (same substance as `entity: package:{id}#{subpath}`)
 * without a second round-trip when the top hit is clearly the right export.
 * Ambiguous top-2 / weak scores stay skinny and point at entity detail.
 */

import { buildPackageImportSpecifier } from '#worker/package-registry/package-import-specifier.ts'

import {
	confidentMatchMinJevConfidence,
	confidentMatchMinJevScore,
	exportCallContractMinJevMeanConfidence,
	exportCallContractMinScoreGap,
	exportCallContractMinTopScore,
	inlineExportCallContractTypeMaxLength,
} from './search-constants.ts'
import {
	buildPackageActionImportUsage,
	compactCapabilityInputTypeDefinition,
	getPrimaryPackageActionFunction,
} from './search-format-helpers.ts'
import type {
	JevSearchRerankOutcome,
	SearchMatch,
} from './search-format-types.ts'
import type { JevScoredCandidate } from './search-jev-rerank.ts'
import type { SearchCandidate } from './search-types.ts'

type PackageSearchMatch = Extract<SearchMatch, { type: 'package' }>
type PackageActionMatch = NonNullable<
	PackageSearchMatch['actionMatches']
>[number]

function isDefaultExportName(name: string) {
	return name === 'default' || name === 'home'
}

function buildExportExecuteExample(input: {
	packageName: string
	subpath: string
	functions: ReadonlyArray<{ name: string }>
}): string {
	const importSpecifier = buildPackageImportSpecifier(
		input.packageName,
		input.subpath,
	)
	const primary = getPrimaryPackageActionFunction({
		functions: input.functions,
	})
	if (!primary) {
		return `import * as exported from ${JSON.stringify(importSpecifier)}

export default async function main() {
	return exported
}`
	}
	const isDefaultImport = isDefaultExportName(primary.name)
	const localName = isDefaultImport ? 'action' : primary.name
	const importLine = isDefaultImport
		? `import ${localName} from ${JSON.stringify(importSpecifier)}`
		: `import { ${localName} } from ${JSON.stringify(importSpecifier)}`
	return `${importLine}

export default async function main(params) {
	return await ${localName}(params)
}`
}

/**
 * Score for a post-collapse match from the ranked candidate list that
 * produced it. Collapse can drop/replace leading synthesized MCP tools, so
 * index 0 of the candidate list is not always `matches[0]`.
 */
function finalScoreForMatch(
	rankedCandidates: ReadonlyArray<SearchCandidate>,
	match: SearchMatch | undefined,
): number | null {
	if (!match) return null
	const candidate = rankedCandidates.find((entry) => entry.match === match)
	return candidate?.scoreComponents.final ?? null
}

/**
 * Whether the top ranked hit should carry an inlined export call contract.
 *
 * Uses post-Jev meanConfidence when Jev applied; otherwise score gap and
 * top-1 floor from the candidates that correspond to the post-collapse
 * matches (not pre-collapse index 0/1). Ambiguous top-2 never inlines.
 * With `search-confident-match-detail` on, see
 * {@link selectConfidentMatchExport} instead.
 */
export function shouldInlineExportCallContract(input: {
	matches: ReadonlyArray<SearchMatch>
	rankedCandidates: ReadonlyArray<SearchCandidate>
	jevOutcome: JevSearchRerankOutcome
	jevMeanConfidence: number | null
}): boolean {
	const [topMatch, secondMatch] = input.matches
	if (topMatch?.type !== 'package' || !topMatch.exportSubpath) return false
	const [actionMatch] = topMatch.actionMatches ?? []
	if (!actionMatch) return false

	if (input.jevOutcome === 'applied') {
		const mean = input.jevMeanConfidence
		if (mean == null || mean < exportCallContractMinJevMeanConfidence) {
			return false
		}
		// Same-package rival export in slot 2 → keep skinny; entity for detail.
		if (
			secondMatch?.type === 'package' &&
			secondMatch.exportSubpath &&
			secondMatch.kodyId === topMatch.kodyId
		) {
			return false
		}
		return true
	}

	return clearsHybridFloors(input.rankedCandidates, topMatch, secondMatch)
}

function clearsHybridFloors(
	rankedCandidates: ReadonlyArray<SearchCandidate>,
	topMatch: SearchMatch,
	secondMatch: SearchMatch | undefined,
): boolean {
	const topScore = finalScoreForMatch(rankedCandidates, topMatch)
	if (topScore == null || topScore < exportCallContractMinTopScore) {
		return false
	}
	const secondScore = finalScoreForMatch(rankedCandidates, secondMatch)
	if (secondScore == null) return true
	return topScore - secondScore >= exportCallContractMinScoreGap
}

/**
 * The one export a top package hit clearly points at: its own export, or
 * for a parent package hit, the best action match when no sibling export
 * scores within {@link exportCallContractMinScoreGap} of it.
 */
function clearWinningExport(
	topMatch: PackageSearchMatch,
): PackageActionMatch | null {
	const [first, second] = topMatch.actionMatches ?? []
	if (!first) return null
	if (topMatch.exportSubpath) {
		return first.subpath === topMatch.exportSubpath ? first : null
	}
	if (second && first.score - second.score < exportCallContractMinScoreGap) {
		return null
	}
	return first
}

function isSamePackageExport(
	match: SearchMatch | undefined,
	kodyId: string,
	subpath: string,
): boolean {
	return (
		match?.type === 'package' &&
		match.kodyId === kodyId &&
		match.exportSubpath === subpath
	)
}

/**
 * `search-confident-match-detail` gate. Returns the export to inline, or
 * null to stay skinny.
 *
 * - Jev applied: the top item's own Score and confidence (not the pool
 *   mean) must clear {@link confidentMatchMinJevScore} and
 *   {@link confidentMatchMinJevConfidence}.
 * - Jev skipped or fell back: the hybrid top-score and gap floors, where
 *   the winning export of a top parent package is the same item, not a
 *   rival.
 * - A different export of the same package in slot 2 is a rival: stay
 *   skinny and let the caller open entity detail.
 */
export function selectConfidentMatchExport(input: {
	matches: ReadonlyArray<SearchMatch>
	rankedCandidates: ReadonlyArray<SearchCandidate>
	jevOutcome: JevSearchRerankOutcome
	jevScored?: ReadonlyArray<JevScoredCandidate>
}): PackageActionMatch | null {
	const [topMatch, ...rest] = input.matches
	if (topMatch?.type !== 'package') return null
	const target = clearWinningExport(topMatch)
	if (!target) return null
	const others = rest.filter(
		(match) => !isSamePackageExport(match, topMatch.kodyId, target.subpath),
	)
	const secondMatch = others[0]
	if (
		secondMatch?.type === 'package' &&
		secondMatch.kodyId === topMatch.kodyId &&
		secondMatch.exportSubpath
	) {
		return null
	}
	if (input.jevOutcome === 'applied') {
		const scored = input.jevScored?.find(
			(entry) => entry.candidate.match === topMatch,
		)
		if (!scored) return null
		return scored.score >= confidentMatchMinJevScore &&
			scored.confidence >= confidentMatchMinJevConfidence
			? target
			: null
	}
	return clearsHybridFloors(input.rankedCandidates, topMatch, secondMatch)
		? target
		: null
}

/**
 * Turn a top parent package hit into its winning export in place, and drop
 * the now-duplicate export hit lower in the list.
 */
function promoteParentToExport(
	matches: Array<SearchMatch>,
	target: PackageActionMatch,
): void {
	const topMatch = matches[0]
	if (topMatch?.type !== 'package' || topMatch.exportSubpath) return
	const primary = getPrimaryPackageActionFunction(target)
	topMatch.exportSubpath = target.subpath
	topMatch.actionMatches = [target]
	topMatch.title = `${topMatch.name} ${primary?.name ?? target.subpath}`
	if (target.description) topMatch.description = target.description
	const duplicate = matches.findIndex(
		(match, index) =>
			index > 0 && isSamePackageExport(match, topMatch.kodyId, target.subpath),
	)
	if (duplicate > 0) matches.splice(duplicate, 1)
}

/**
 * Attach a compact export call contract to the top match when confidence
 * is high. Mutates `matches[0]` in place (same pattern as capability shapes).
 */
export function attachHighConfidenceExportCallContract(input: {
	matches: Array<SearchMatch>
	rankedCandidates: ReadonlyArray<SearchCandidate>
	jevOutcome: JevSearchRerankOutcome
	jevMeanConfidence: number | null
	/** `search-confident-match-detail`: per-item Jev gate and parent promotion. */
	confidentMatchDetail?: boolean
	jevScored?: ReadonlyArray<JevScoredCandidate>
}): void {
	if (input.confidentMatchDetail) {
		const target = selectConfidentMatchExport(input)
		if (!target) return
		promoteParentToExport(input.matches, target)
	} else if (!shouldInlineExportCallContract(input)) {
		return
	}
	const topMatch = input.matches[0]
	if (topMatch?.type !== 'package' || !topMatch.exportSubpath) return
	const [actionMatch] = topMatch.actionMatches ?? []
	if (!actionMatch) return

	const importSpecifier = buildPackageImportSpecifier(
		topMatch.name,
		actionMatch.subpath,
	)
	const primary = getPrimaryPackageActionFunction(actionMatch)
	const usage = primary
		? buildPackageActionImportUsage({
				packageName: topMatch.name,
				subpath: actionMatch.subpath,
				functionName: primary.name,
			})
		: `import * as exported from ${JSON.stringify(importSpecifier)}`
	const rawType =
		actionMatch.typeDefinition ??
		primary?.typeDefinition ??
		actionMatch.functions.map((fn) => fn.typeDefinition).find(Boolean) ??
		null
	let typeDefinition: string | null = null
	let typeDefinitionTruncated = false
	if (rawType) {
		const compact = compactCapabilityInputTypeDefinition(rawType, {
			maxLength: inlineExportCallContractTypeMaxLength,
		})
		typeDefinition = compact.definition
		typeDefinitionTruncated = compact.truncated
	}
	topMatch.exportCallContract = {
		importSpecifier,
		usage,
		executeExample: buildExportExecuteExample({
			packageName: topMatch.name,
			subpath: actionMatch.subpath,
			functions: actionMatch.functions,
		}),
		typeDefinition,
		...(typeDefinitionTruncated ? { typeDefinitionTruncated: true } : {}),
		functions: actionMatch.functions.map((fn) => ({
			name: fn.name,
			description: fn.description,
			typeDefinition: fn.typeDefinition
				? compactCapabilityInputTypeDefinition(fn.typeDefinition, {
						maxLength: inlineExportCallContractTypeMaxLength,
					}).definition
				: null,
		})),
	}
}
