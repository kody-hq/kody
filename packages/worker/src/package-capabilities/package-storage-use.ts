import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { packageSourceFiles } from '#worker/credentials/credential-needs-closure.ts'
import { parseModuleSource } from '#worker/module-source.ts'
import { readPublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'

const scannableModuleFilePattern = /\.(?:[cm]?[jt]s|[jt]sx)$/
const typeDeclarationFilePattern = /\.d\.[cm]?ts$/

/**
 * Identifier and capability names that mean package storage use when they
 * appear as code (not merely as text inside a string or template).
 */
const storageIdentifierPattern =
	/\b(packageStorage|readOnlyPackageStorage|storageQuery|storageExport)\b/g

/**
 * Dynamic property access that names storage even when the key is a string
 * literal: obj["packageStorage"], foo['storageQuery']. Kept even though the
 * name sits in quotes, because that is real access, not slide-deck prose.
 */
const storageBracketKeyPattern =
	/\[\s*(['"`])(packageStorage|readOnlyPackageStorage|storageQuery|storageExport)\1\s*\]/g

/**
 * Computed `kody[...]` / `kody?.[...]` access cannot be resolved statically,
 * so any occurrence in code still lists storage.
 */
const kodyBracketPattern = /\bkody\s*(?:\?\.)?\s*\[/g

export type PackageStorageDetectionPattern =
	| 'packageStorage'
	| 'readOnlyPackageStorage'
	| 'storageQuery'
	| 'storageExport'
	| 'kodyBracket'
	| 'bracketKey'

export type PackageStorageMatch = {
	path: string
	line: number
	column: number
	pattern: PackageStorageDetectionPattern
	/**
	 * `read` only for a proven `readOnlyPackageStorage()` use in a file that
	 * parsed. Everything else (including any match in a file that did not
	 * parse) is `write`.
	 */
	access: PackageStorageAccess
	/** Short source excerpt around the match for agents and the approval page. */
	snippet: string
}

/** What a storage use reaches: read-only, or read and write. */
export type PackageStorageAccess = 'read' | 'write'

type AstNode = {
	type: string
	start?: number | null
	end?: number | null
	[key: string]: unknown
}

/**
 * Collect source ranges that are string / template / JSX text only. Uses
 * Babel so regex literals and JSX apostrophes cannot open a string range
 * that swallows later code. Returns null when the file does not parse:
 * callers must fail closed (do not skip any matches).
 */
async function collectStringTextRanges(
	source: string,
	matchStarts: ReadonlyArray<number>,
): Promise<Array<{ start: number; end: number }> | null> {
	let parsed: AstNode
	try {
		parsed = (await parseModuleSource(source)) as unknown as AstNode
	} catch (error) {
		reportHandledError('parse-package-storage-use-source', error)
		return null
	}
	const ranges: Array<{ start: number; end: number }> = []
	walkMatchRanges(parsed, matchStarts, (node) => {
		if (
			node.type !== 'StringLiteral' &&
			node.type !== 'DirectiveLiteral' &&
			node.type !== 'TemplateElement' &&
			node.type !== 'JSXText'
		) {
			return
		}
		if (typeof node.start !== 'number' || typeof node.end !== 'number') return
		ranges.push({ start: node.start, end: node.end })
	})
	return ranges
}

function walkMatchRanges(
	node: AstNode,
	matchStarts: ReadonlyArray<number>,
	visit: (node: AstNode) => void,
) {
	if (typeof node.start === 'number' && typeof node.end === 'number') {
		let low = 0
		let high = matchStarts.length
		while (low < high) {
			const mid = (low + high) >>> 1
			if (matchStarts[mid]! < node.start) low = mid + 1
			else high = mid
		}
		if (low === matchStarts.length || matchStarts[low]! >= node.end) return
	}
	visit(node)
	for (const key in node) {
		if (
			key === 'loc' ||
			key === 'start' ||
			key === 'end' ||
			key === 'range' ||
			key === 'leadingComments' ||
			key === 'trailingComments' ||
			key === 'innerComments' ||
			key === 'comments'
		) {
			continue
		}
		const value = node[key]
		if (Array.isArray(value)) {
			for (const child of value) {
				if (child && typeof child === 'object' && 'type' in child) {
					walkMatchRanges(child as AstNode, matchStarts, visit)
				}
			}
			continue
		}
		if (value && typeof value === 'object' && 'type' in value) {
			walkMatchRanges(value as AstNode, matchStarts, visit)
		}
	}
}

function isInsideRanges(
	index: number,
	end: number,
	ranges: ReadonlyArray<{ start: number; end: number }>,
) {
	return ranges.some((range) => index >= range.start && end <= range.end)
}

/**
 * True when this match should be treated as prose. Fail closed: when ranges
 * are null (parse failure), never skip.
 */
function isProseMatch(
	index: number,
	end: number,
	ranges: Array<{ start: number; end: number }> | null,
) {
	if (ranges === null) return false
	return isInsideRanges(index, end, ranges)
}

/**
 * Only `readOnlyPackageStorage` in a file that parsed reads as read-only.
 * Fail closed: any other name, or a parse failure, is read and write.
 */
function readOnlyMatchAccess(
	name: string,
	ranges: Array<{ start: number; end: number }> | null,
): PackageStorageAccess {
	return name === 'readOnlyPackageStorage' && ranges !== null ? 'read' : 'write'
}

function lineAndColumn(source: string, index: number) {
	let line = 1
	let lineStart = 0
	for (let i = 0; i < index && i < source.length; i++) {
		if (source[i] === '\n') {
			line++
			lineStart = i + 1
		}
	}
	return { line, column: index - lineStart + 1 }
}

function snippetAround(source: string, index: number, length: number) {
	const from = Math.max(0, index - 40)
	const to = Math.min(source.length, index + length + 40)
	return source.slice(from, to).replace(/\s+/g, ' ').trim()
}

function pushMatch(
	matches: Array<PackageStorageMatch>,
	path: string,
	source: string,
	index: number,
	length: number,
	pattern: PackageStorageDetectionPattern,
	access: PackageStorageAccess,
) {
	const { line, column } = lineAndColumn(source, index)
	matches.push({
		path,
		line,
		column,
		pattern,
		access,
		snippet: snippetAround(source, index, length),
	})
}

/**
 * Find package-storage use sites in module source. Occurrences that sit
 * entirely inside string, template, or JSX text are ignored (slide decks and
 * docs in `.generated.ts` blobs). Dynamic forms still count:
 * - `packageStorage` / `readOnlyPackageStorage` / `storageQuery` /
 *   `storageExport` as code identifiers
 * - `kody[` / `kody?.[` in code
 * - `["packageStorage"]`-style bracket keys when the `[` is in code
 *
 * Parse failures fail closed: every regex hit counts (no prose skip).
 * Residual risk accepted: `new Function("packageStorage()")` and similar
 * eval-of-string forms are not counted. Prefer missing those over treating
 * demo prose as a capability. Comments still count (false positive OK).
 */
export async function findPackageStorageMatchesInSource(
	path: string,
	source: string,
): Promise<Array<PackageStorageMatch>> {
	storageIdentifierPattern.lastIndex = 0
	kodyBracketPattern.lastIndex = 0
	storageBracketKeyPattern.lastIndex = 0
	const identifiers = [...source.matchAll(storageIdentifierPattern)]
	const computed = [...source.matchAll(kodyBracketPattern)]
	const bracketKeys = [...source.matchAll(storageBracketKeyPattern)]
	const matchStarts = [...identifiers, ...computed, ...bracketKeys]
		.map((match) => match.index)
		.sort((left, right) => left - right)
	if (matchStarts.length === 0) return []
	const matches: Array<PackageStorageMatch> = []
	const stringRanges = await collectStringTextRanges(source, matchStarts)

	for (const match of identifiers) {
		const index = match.index ?? 0
		const text = match[1] ?? match[0]!
		if (isProseMatch(index, index + text.length, stringRanges)) continue
		pushMatch(
			matches,
			path,
			source,
			index,
			text.length,
			text as PackageStorageDetectionPattern,
			readOnlyMatchAccess(text, stringRanges),
		)
	}

	for (const match of computed) {
		const index = match.index ?? 0
		const text = match[0]!
		if (isProseMatch(index, index + text.length, stringRanges)) continue
		pushMatch(matches, path, source, index, text.length, 'kodyBracket', 'write')
	}

	// Bracket keys: the name is inside quotes by design. Skip only when the
	// entire `["packageStorage"]` span sits inside a larger string/template/
	// JSX text range (slide prose). Real code access stays.
	for (const match of bracketKeys) {
		const index = match.index ?? 0
		const text = match[0]!
		if (isProseMatch(index, index + text.length, stringRanges)) continue
		pushMatch(
			matches,
			path,
			source,
			index,
			text.length,
			'bracketKey',
			readOnlyMatchAccess(match[2] ?? '', stringRanges),
		)
	}

	return matches
}

async function findPackageStorageMatchesInFiles(
	files: Record<string, string>,
): Promise<Array<PackageStorageMatch>> {
	const matches: Array<PackageStorageMatch> = []
	for (const [path, content] of Object.entries(files)) {
		if (!scannableModuleFilePattern.test(path)) continue
		if (typeDeclarationFilePattern.test(path)) continue
		matches.push(...(await findPackageStorageMatchesInSource(path, content)))
	}
	return matches
}

/**
 * The storage access a set of matches proves: null when nothing uses
 * storage, `read` only when every match is a proven read-only use, else
 * `write`.
 */
function packageStorageAccessOf(
	matches: ReadonlyArray<PackageStorageMatch>,
): PackageStorageAccess | null {
	if (matches.length === 0) return null
	return matches.every((match) => match.access === 'read') ? 'read' : 'write'
}

export async function sourceFilesUsePackageStorage(
	files: Record<string, string>,
): Promise<boolean> {
	return (await findPackageStorageMatchesInFiles(files)).length > 0
}

/** Storage access of scoped source files (for example the app entry graph). */
export async function sourceFilesPackageStorageAccess(
	files: Record<string, string>,
): Promise<PackageStorageAccess | null> {
	return packageStorageAccessOf(await findPackageStorageMatchesInFiles(files))
}

/**
 * Whether a published package's source reaches its package storage bucket.
 * A missing source row or published source snapshot reads as true, so
 * approval never hides storage it could not rule out.
 */
export async function publishedPackageUsesStorage(input: {
	env: Env
	sourceId: string
	publishedCommit: string
}): Promise<boolean> {
	const matches = await findPublishedPackageStorageMatches(input)
	return matches === 'assumed' || matches.length > 0
}

/**
 * Storage matches for a published commit, or `'assumed'` when the published
 * snapshot could not be read (fail closed: treat as uses storage).
 */
export async function findPublishedPackageStorageMatches(input: {
	env: Env
	sourceId: string
	publishedCommit: string
}): Promise<Array<PackageStorageMatch> | 'assumed'> {
	const [source, snapshot] = await Promise.all([
		getEntitySourceById(input.env.APP_DB, input.sourceId),
		readPublishedSourceSnapshot({
			env: input.env,
			sourceId: input.sourceId,
			publishedCommit: input.publishedCommit,
		}),
	])
	if (!source || !snapshot) return 'assumed'
	return await findPackageStorageMatchesInFiles(
		packageSourceFiles({ source, files: snapshot.files }).files,
	)
}
