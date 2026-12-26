import { createHash } from 'node:crypto'
import { execFile, execFileSync } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { isExecutedDirectly } from './node-runtime.ts'
import {
	resolveCurrentPullNumber,
	scanOpenPullRequestMigrationPrefixes,
	type OpenPullRequestFileClaim,
	type OpenPullRequestFileScan,
	formatOversizedPullRequestsWarning,
} from './open-pull-request-migration-prefixes.ts'

const execFileAsync = promisify(execFile)

export const defaultMigrationsDir = path.join(
	'packages',
	'worker',
	'migrations',
)
/**
 * One `<migration filename>.sha256` file per migration, holding its digest.
 * Per-file entries keep concurrent migration pull requests from conflicting on
 * a shared array (#4675).
 */
export const defaultMigrationLedgerDir = path.join('tools', 'migration-ledger')
/** Pre-#4675 single-file ledger, still read from older trusted Git refs. */
const legacyMigrationLedgerPath = path.join('tools', 'migration-ledger.json')
const migrationLedgerEntrySuffix = '.sha256'
export const defaultMigrationRepairsPath = path.join(
	'tools',
	'migration-repairs.json',
)

export type MigrationRepair = {
	filename: string
	fromSha256: string
	toSha256: string
	reason: string
}

export type MigrationRepairsFile = {
	version: 1
	repairs: Array<MigrationRepair>
}
export const defaultKnownMigrationDirectories: ReadonlyArray<string> = [
	defaultMigrationsDir,
	path.join('packages', 'jobs-worker', 'migrations'),
	path.join('packages', 'worker', 'audit-migrations'),
]
export const defaultMigrationReferenceRoots: ReadonlyArray<string> = [
	'docs',
	path.join('packages', 'worker', 'src'),
	path.join('packages', 'worker', 'universal'),
]
export const expectedMigrationBaselineSha256 =
	'aee006f0719e4d967b7485fb3199f8e2eb0660258b7720661b7fc48ce67fc199'
/** The frozen baseline is the first `count` ledger entries (the squash). */
const migrationLedgerBaseline = { count: 1, maximumPrefix: 1 } as const

const migrationFilenameReferencePattern =
	/\b(?<filename>\d{4}-[a-z0-9]+(?:-[a-z0-9]+)*)\.sql\b/g

const placeholderMigrationDescriptions = new Set([
	'my-change',
	'your-change',
	'kebab-case-description',
])

const migrationReferenceFilePattern = /\.(?:md|mdx|mdc|ts|tsx)$/

const skipMigrationReferenceDirectoryNames = new Set([
	'node_modules',
	'.git',
	'dist',
	'.tmp',
])

/** Point-in-time records may name pre-squash or retired files. */
export const exemptMigrationReferencePrefixes: ReadonlyArray<string> = [
	'docs/contributing/decisions/',
	'docs/audits/',
]

/**
 * Exact grandfathered duplicate-prefix pairs. The 2026-08-04 migration
 * squash (0001-squashed-init.sql) retired every historical duplicate, so
 * this list is empty; new duplicates are always rejected.
 */
export const allowedHistoricalDuplicateMigrationFilenames: ReadonlyArray<string> =
	[]

const allowedHistoricalDuplicateMigrationFilenameSet = new Set<string>(
	allowedHistoricalDuplicateMigrationFilenames,
)

const migrationFilenamePattern =
	/^(?<prefix>\d{4})-(?<description>[a-z0-9]+(?:-[a-z0-9]+)*)\.sql$/

export type ParsedMigrationFilename = {
	prefix: string
	description: string
}

export type MigrationFilenameCheckResult = {
	ok: boolean
	errors: Array<string>
	nextPrefix: string
	maxPrefix: number
}

type MigrationFilenameReferenceFile = {
	path: string
	content: string
}

export type MigrationLedgerEntry = {
	filename: string
	sha256: string
}

export type MigrationLedger = {
	/** Sorted by filename. */
	migrations: Array<MigrationLedgerEntry>
}

type LegacyMigrationLedger = {
	version: 1
	baselineSha256: string
	migrations: Array<MigrationLedgerEntry>
}

export type TrustedMigrationHistory = {
	ref: string
	files: Array<MigrationLedgerEntry>
	ledgerEntries: Array<MigrationLedgerEntry>
	/**
	 * The trusted ref's own frozen baseline digest, or null when the ref has
	 * no ledger. When this differs from the current
	 * `expectedMigrationBaselineSha256`, the trusted ref sits on the other
	 * side of a migration squash and its per-file history is incomparable;
	 * cross-history checks are skipped for exactly that one transition while
	 * the frozen baseline and ledger integrity checks keep protecting the
	 * current epoch.
	 */
	ledgerBaselineSha256: string | null
}

type GitOutput = (
	args: ReadonlyArray<string>,
	options?: { trim?: boolean },
) => Promise<string | null>

export type TrustedMigrationBaseOptions = {
	env?: NodeJS.ProcessEnv
	git?: GitOutput
}

export function parseMigrationFilename(
	filename: string,
): ParsedMigrationFilename | null {
	const match = migrationFilenamePattern.exec(filename)
	if (!match?.groups) {
		return null
	}
	const prefix = match.groups.prefix
	const description = match.groups.description
	if (!prefix || !description) {
		return null
	}
	return { prefix, description }
}

export function getMaxMigrationPrefix(
	filenames: ReadonlyArray<string>,
): number {
	let maxPrefix = 0
	for (const filename of filenames) {
		const parsed = parseMigrationFilename(filename)
		if (!parsed) {
			continue
		}
		maxPrefix = Math.max(maxPrefix, Number(parsed.prefix))
	}
	return maxPrefix
}

export function formatMigrationPrefix(prefix: number): string {
	return String(prefix).padStart(4, '0')
}

export function getNextMigrationPrefix(
	filenames: ReadonlyArray<string>,
): string {
	return formatMigrationPrefix(getMaxMigrationPrefix(filenames) + 1)
}

function suggestNextPrefix(nextPrefix: string): string {
	return `Use the next free prefix ${nextPrefix} (for example, ${nextPrefix}-your-change.sql).`
}

export function isPlaceholderMigrationFilename(filename: string) {
	const parsed = parseMigrationFilename(filename)
	return (
		parsed !== null && placeholderMigrationDescriptions.has(parsed.description)
	)
}

export function collectMigrationFilenameReferences(content: string) {
	const filenames: Array<string> = []
	const seen = new Set<string>()
	for (const match of content.matchAll(migrationFilenameReferencePattern)) {
		const filename = match.groups?.filename
		if (!filename) {
			continue
		}
		const withExtension = `${filename}.sql`
		if (seen.has(withExtension)) {
			continue
		}
		seen.add(withExtension)
		filenames.push(withExtension)
	}
	return filenames
}

export function checkMigrationFilenameReferences(input: {
	knownFilenames: ReadonlySet<string>
	files: ReadonlyArray<MigrationFilenameReferenceFile>
}): Array<string> {
	const errors: Array<string> = []
	for (const file of input.files) {
		if (
			exemptMigrationReferencePrefixes.some((prefix) =>
				file.path.startsWith(prefix),
			)
		) {
			continue
		}
		for (const filename of collectMigrationFilenameReferences(file.content)) {
			if (input.knownFilenames.has(filename)) {
				continue
			}
			if (isPlaceholderMigrationFilename(filename)) {
				continue
			}
			errors.push(
				`${file.path} references migration "${filename}", which is not in ${defaultMigrationsDir} (or jobs/audit migration directories). After a renumber, update the reference to the current filename.`,
			)
		}
	}
	return errors
}

function isMissingPathError(error: unknown) {
	return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

async function readExistingDirectoryEntries(directory: string) {
	try {
		return await readdir(directory, { withFileTypes: true })
	} catch (error) {
		if (isMissingPathError(error)) return []
		throw error
	}
}

/** Lint rule tests write fixtures into source, which can vanish mid-scan. */
async function readExistingFile(filePath: string) {
	try {
		return await readFile(filePath, 'utf8')
	} catch (error) {
		if (isMissingPathError(error)) return null
		throw error
	}
}

async function collectMigrationReferenceFiles(
	directory: string,
	relativePrefix: string,
): Promise<Array<MigrationFilenameReferenceFile>> {
	const entries = await readExistingDirectoryEntries(directory)
	const files: Array<MigrationFilenameReferenceFile> = []
	for (const entry of entries) {
		if (entry.isDirectory()) {
			if (skipMigrationReferenceDirectoryNames.has(entry.name)) {
				continue
			}
			files.push(
				...(await collectMigrationReferenceFiles(
					path.join(directory, entry.name),
					`${relativePrefix}/${entry.name}`,
				)),
			)
			continue
		}
		if (!entry.isFile() || !migrationReferenceFilePattern.test(entry.name)) {
			continue
		}
		const relativePath = `${relativePrefix}/${entry.name}`.replaceAll('\\', '/')
		const content = await readExistingFile(path.join(directory, entry.name))
		if (content === null) continue
		files.push({ path: relativePath, content })
	}
	return files
}

export async function listKnownMigrationFilenames(
	directories: ReadonlyArray<string> = defaultKnownMigrationDirectories,
): Promise<Set<string>> {
	const filenames = new Set<string>()
	for (const directory of directories) {
		const entries = await readExistingDirectoryEntries(directory)
		for (const entry of entries) {
			if (entry.isFile() && entry.name.endsWith('.sql')) {
				filenames.add(entry.name)
			}
		}
	}
	return filenames
}

export async function checkRepositoryMigrationFilenameReferences(
	cwd: string = process.cwd(),
	roots: ReadonlyArray<string> = defaultMigrationReferenceRoots,
	knownDirectories: ReadonlyArray<string> = defaultKnownMigrationDirectories,
): Promise<Array<string>> {
	const knownFilenames = await listKnownMigrationFilenames(
		knownDirectories.map((directory) => path.join(cwd, directory)),
	)
	const files: Array<MigrationFilenameReferenceFile> = []
	for (const root of roots) {
		files.push(
			...(await collectMigrationReferenceFiles(path.join(cwd, root), root)),
		)
	}
	return checkMigrationFilenameReferences({ knownFilenames, files })
}

export const forbiddenNewOwnerColumnNames: ReadonlySet<string> = new Set([
	'user_id',
	'owner_user_id',
	'owner_id',
])

/**
 * First migration prefix subject to the owner-column naming rule (ADR 0060).
 * Migrations below this prefix are grandfathered; new migrations must use
 * `org_id` (org-owned `OwnerId`), `person_id` (acting `PersonId`), or
 * `users_rowid` (INTEGER FK to `users.id`).
 */
export const ownerColumnNamingEnforcementStartPrefix = 415

function stripSqlCommentsAndLiterals(sql: string): string {
	let out = ''
	let i = 0
	while (i < sql.length) {
		const ch = sql[i]
		const next = sql[i + 1]
		if (ch === '"' || ch === '`') {
			const quote = ch
			out += ch
			i += 1
			while (i < sql.length) {
				if (sql[i] === quote && sql[i + 1] === quote) {
					out += quote + quote
					i += 2
					continue
				}
				out += sql[i]
				if (sql[i] === quote) {
					i += 1
					break
				}
				i += 1
			}
			continue
		}
		if (ch === '[') {
			out += ch
			i += 1
			while (i < sql.length) {
				out += sql[i]
				if (sql[i] === ']') {
					i += 1
					break
				}
				i += 1
			}
			continue
		}
		if (ch === '-' && next === '-') {
			while (i < sql.length && sql[i] !== '\n') i += 1
			continue
		}
		if (ch === '/' && next === '*') {
			i += 2
			while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) {
				if (sql[i] === '\n') out += '\n'
				i += 1
			}
			i += 2
			out += ' '
			continue
		}
		if (ch === "'") {
			const start = i
			i += 1
			while (i < sql.length) {
				if (sql[i] === "'" && sql[i + 1] === "'") {
					i += 2
					continue
				}
				if (sql[i] === "'") {
					i += 1
					break
				}
				i += 1
			}
			const raw = sql.slice(start, i)
			const inner = raw.slice(1, -1)
			// Preserve bare single-quoted identifiers (SQLite accepts 'col' as a
			// column name) while stripping arbitrary string literals that might
			// contain SQL keywords or multi-word text.
			out += /^[a-zA-Z_][a-zA-Z0-9_$]*$/.test(inner) ? raw : "''"
			continue
		}
		out += ch
		i += 1
	}
	return out
}

function unquoteSqlIdentifier(raw: string): string {
	const trimmed = raw.trim()
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith('`') && trimmed.endsWith('`')) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'")) ||
		(trimmed.startsWith('[') && trimmed.endsWith(']'))
	) {
		return trimmed.slice(1, -1).toLowerCase()
	}
	return trimmed.toLowerCase()
}

const sqlIdentSource =
	'(?:"(?:""|[^"])+"|`(?:``|[^`])+`|\'(?:\'\'|[^\'])+\'|\\[[^\\]]+\\]|[a-zA-Z_][a-zA-Z0-9_$]*)'

const sqlTableConstraintKeywords = new Set([
	'primary',
	'unique',
	'foreign',
	'check',
	'constraint',
])

function skipSqlQuoted(text: string, index: number): number {
	const ch = text[index]
	if (ch === '"' || ch === '`' || ch === "'") {
		let i = index + 1
		while (i < text.length) {
			if (text[i] === ch && text[i + 1] === ch) {
				i += 2
				continue
			}
			if (text[i] === ch) return i
			i += 1
		}
		return text.length - 1
	}
	if (ch === '[') {
		let i = index + 1
		while (i < text.length && text[i] !== ']') i += 1
		return Math.min(i, text.length - 1)
	}
	return index
}

function splitTopLevelSqlCommaItems(body: string): Array<string> {
	const items: Array<string> = []
	let depth = 0
	let start = 0
	for (let i = 0; i < body.length; i += 1) {
		const ch = body[i]
		if (ch === '"' || ch === '`' || ch === "'" || ch === '[') {
			i = skipSqlQuoted(body, i)
			continue
		}
		if (ch === '(') depth += 1
		else if (ch === ')') depth = Math.max(0, depth - 1)
		else if (ch === ',' && depth === 0) {
			items.push(body.slice(start, i))
			start = i + 1
		}
	}
	items.push(body.slice(start))
	return items
}

function extractTopLevelSelectClause(sql: string, startIndex: number): string {
	let depth = 0
	for (let i = startIndex; i < sql.length; i += 1) {
		const ch = sql[i]
		if (ch === '"' || ch === '`' || ch === "'" || ch === '[') {
			i = skipSqlQuoted(sql, i)
			continue
		}
		if (ch === '(') {
			depth += 1
			continue
		}
		if (ch === ')') {
			depth = Math.max(0, depth - 1)
			continue
		}
		if (depth !== 0) continue
		if (ch === ';') return sql.slice(startIndex, i)
		if (
			(i === startIndex || /\s/.test(sql[i - 1] ?? '')) &&
			/^(?:FROM|WHERE|GROUP|ORDER|LIMIT|UNION|INTERSECT|EXCEPT|VALUES)\b/i.test(
				sql.slice(i),
			)
		) {
			return sql.slice(startIndex, i)
		}
	}
	return sql.slice(startIndex)
}

export function collectIntroducedMigrationColumnNames(
	sql: string,
): Array<string> {
	const cleaned = stripSqlCommentsAndLiterals(sql)
	const introduced: Array<string> = []
	const createTableRe = new RegExp(
		`\\bCREATE\\s+(?:TEMP(?:ORARY)?\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:${sqlIdentSource}\\.)?${sqlIdentSource}\\s*\\(`,
		'gi',
	)
	const leadingIdentRe = new RegExp(
		`^(?<ident>${sqlIdentSource})(?=\\s|,|\\)|$)`,
	)
	for (const match of cleaned.matchAll(createTableRe)) {
		const openParenIndex = match.index + match[0].length - 1
		let depth = 0
		let closeParenIndex = -1
		for (let i = openParenIndex; i < cleaned.length; i += 1) {
			const ch = cleaned[i]
			if (ch === '"' || ch === '`' || ch === "'" || ch === '[') {
				i = skipSqlQuoted(cleaned, i)
				continue
			}
			if (ch === '(') depth += 1
			else if (ch === ')') {
				depth -= 1
				if (depth === 0) {
					closeParenIndex = i
					break
				}
			}
		}
		if (closeParenIndex === -1) continue
		const body = cleaned.slice(openParenIndex + 1, closeParenIndex)
		for (const item of splitTopLevelSqlCommaItems(body)) {
			const trimmed = item.trim()
			if (!trimmed) continue
			const identMatch = leadingIdentRe.exec(trimmed)
			if (!identMatch?.groups?.ident) continue
			const name = unquoteSqlIdentifier(identMatch.groups.ident)
			if (sqlTableConstraintKeywords.has(name)) continue
			introduced.push(name)
		}
	}

	const createTableAsSelectRe = new RegExp(
		`\\bCREATE\\s+(?:TEMP(?:ORARY)?\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:${sqlIdentSource}\\.)?${sqlIdentSource}\\s+AS\\s+SELECT\\s+(?:(?:DISTINCT|ALL)\\s+)?`,
		'gi',
	)
	const selectAliasRe = new RegExp(
		`\\s+AS\\s+(?<ident>${sqlIdentSource})\\s*$`,
		'i',
	)
	const selectColumnRe = new RegExp(
		`^(?:${sqlIdentSource}\\s*\\.\\s*)?(?<ident>${sqlIdentSource})$`,
	)
	for (const match of cleaned.matchAll(createTableAsSelectRe)) {
		const selectList = extractTopLevelSelectClause(
			cleaned,
			match.index + match[0].length,
		)
		for (const item of splitTopLevelSqlCommaItems(selectList)) {
			const trimmed = item.trim()
			if (!trimmed || trimmed === '*') continue
			const aliasMatch = selectAliasRe.exec(trimmed)
			if (aliasMatch?.groups?.ident) {
				introduced.push(unquoteSqlIdentifier(aliasMatch.groups.ident))
				continue
			}
			if (trimmed.startsWith("'")) continue
			const colMatch = selectColumnRe.exec(trimmed)
			if (colMatch?.groups?.ident) {
				introduced.push(unquoteSqlIdentifier(colMatch.groups.ident))
			}
		}
	}

	const alterAddRe = new RegExp(
		`\\bALTER\\s+TABLE\\s+(?:${sqlIdentSource}\\.)?${sqlIdentSource}\\s+ADD\\s+(?:COLUMN\\s+)?(?<ident>${sqlIdentSource})(?=\\s|;|$)`,
		'gi',
	)
	for (const match of cleaned.matchAll(alterAddRe)) {
		if (match.groups?.ident) {
			introduced.push(unquoteSqlIdentifier(match.groups.ident))
		}
	}

	const alterRenameToRe = new RegExp(
		`\\bALTER\\s+TABLE\\s+(?:${sqlIdentSource}\\.)?${sqlIdentSource}\\s+RENAME\\s+(?:COLUMN\\s+)?${sqlIdentSource}\\s+TO\\s+(?<ident>${sqlIdentSource})(?=\\s|;|$)`,
		'gi',
	)
	for (const match of cleaned.matchAll(alterRenameToRe)) {
		if (match.groups?.ident) {
			introduced.push(unquoteSqlIdentifier(match.groups.ident))
		}
	}

	return introduced
}

export function checkNewMigrationOwnerColumnNames(input: {
	files: ReadonlyArray<{ filename: string; content: string }>
	minPrefix?: number
}): Array<string> {
	const minPrefix = input.minPrefix ?? 0
	const errors: Array<string> = []
	for (const file of input.files) {
		const parsed = parseMigrationFilename(file.filename)
		if (parsed && Number(parsed.prefix) < minPrefix) {
			continue
		}
		const seen = new Set<string>()
		for (const column of collectIntroducedMigrationColumnNames(file.content)) {
			if (!forbiddenNewOwnerColumnNames.has(column) || seen.has(column)) {
				continue
			}
			seen.add(column)
			errors.push(
				`${file.filename} introduces forbidden owner column "${column}". Name org-owned columns "org_id", acting-person columns "person_id", and INTEGER references to users.id "users_rowid" (see ADR 0060).`,
			)
		}
	}
	return errors
}

export function checkMigrationFilenames(
	filenames: ReadonlyArray<string>,
): MigrationFilenameCheckResult {
	const sortedFilenames = [...filenames].sort()
	const maxPrefix = getMaxMigrationPrefix(sortedFilenames)
	const nextPrefix = formatMigrationPrefix(maxPrefix + 1)
	const errors: Array<string> = []
	const filesByPrefix = new Map<string, Array<string>>()

	for (const filename of sortedFilenames) {
		const parsed = parseMigrationFilename(filename)
		if (!parsed) {
			errors.push(
				`Invalid migration filename "${filename}". Expected NNNN-kebab-case-description.sql with a 4-digit prefix and lowercase kebab-case segments. ${suggestNextPrefix(nextPrefix)}`,
			)
			continue
		}

		const filesForPrefix = filesByPrefix.get(parsed.prefix) ?? []
		filesForPrefix.push(filename)
		filesByPrefix.set(parsed.prefix, filesForPrefix)
	}

	const prefixes = [...filesByPrefix.keys()].sort()
	for (const prefix of prefixes) {
		const filesForPrefix = filesByPrefix.get(prefix)
		if (!filesForPrefix || filesForPrefix.length <= 1) {
			continue
		}

		const disallowedFiles = filesForPrefix.filter(
			(filename) =>
				!allowedHistoricalDuplicateMigrationFilenameSet.has(filename),
		)
		const isAllowedHistoricalPair =
			disallowedFiles.length === 0 && filesForPrefix.length === 2

		if (isAllowedHistoricalPair) {
			continue
		}

		const allowedPairForPrefix = allowedHistoricalDuplicateMigrationFilenames
			.filter((filename) => filename.startsWith(`${prefix}-`))
			.join(', ')

		if (allowedPairForPrefix.length > 0) {
			const offendingFiles =
				disallowedFiles.length > 0 ? disallowedFiles : filesForPrefix
			errors.push(
				`Duplicate migration prefix ${prefix} is only allowed for the grandfathered pair (${allowedPairForPrefix}). Offending file(s): ${offendingFiles.join(', ')}. Files with this prefix: ${filesForPrefix.join(', ')}. ${suggestNextPrefix(nextPrefix)}`,
			)
			continue
		}

		errors.push(
			`Duplicate migration prefix ${prefix}: ${filesForPrefix.join(', ')}. ${suggestNextPrefix(nextPrefix)}`,
		)
	}

	return {
		ok: errors.length === 0,
		errors,
		nextPrefix,
		maxPrefix,
	}
}

export function hashMigrationContent(value: string | Uint8Array): string {
	// TextDecoder removes one leading UTF-8 BOM. Git callers that already
	// decoded the file as a string need the same normalization.
	const text =
		typeof value === 'string'
			? value.replace(/^\uFEFF/, '')
			: new TextDecoder().decode(value)
	const canonicalLfText = text.replace(/\r\n?/g, '\n')
	return createHash('sha256').update(canonicalLfText).digest('hex')
}

function getBaselineSha256(
	entries: ReadonlyArray<MigrationLedgerEntry>,
): string {
	return createHash('sha256').update(JSON.stringify(entries)).digest('hex')
}

function isLegacyMigrationLedger(
	value: unknown,
): value is LegacyMigrationLedger {
	if (!value || typeof value !== 'object') {
		return false
	}
	const candidate = value as Partial<LegacyMigrationLedger>
	return (
		candidate.version === 1 &&
		typeof candidate.baselineSha256 === 'string' &&
		Array.isArray(candidate.migrations) &&
		candidate.migrations.every(
			(entry) =>
				entry !== null &&
				typeof entry === 'object' &&
				typeof entry.filename === 'string' &&
				typeof entry.sha256 === 'string' &&
				/^[a-f0-9]{64}$/.test(entry.sha256),
		)
	)
}

export function isMigrationRepairsFile(
	value: unknown,
): value is MigrationRepairsFile {
	if (!value || typeof value !== 'object') {
		return false
	}
	const candidate = value as MigrationRepairsFile
	return (
		candidate.version === 1 &&
		Array.isArray(candidate.repairs) &&
		candidate.repairs.every(
			(entry) =>
				entry !== null &&
				typeof entry === 'object' &&
				typeof entry.filename === 'string' &&
				typeof entry.fromSha256 === 'string' &&
				/^[a-f0-9]{64}$/.test(entry.fromSha256) &&
				typeof entry.toSha256 === 'string' &&
				/^[a-f0-9]{64}$/.test(entry.toSha256) &&
				typeof entry.reason === 'string' &&
				entry.reason.trim().length > 0,
		)
	)
}

/**
 * One-shot allowlist for rewriting a migration that landed on `main` but never
 * applied successfully (D1 rolled back before `d1_migrations` recorded it).
 * Match is filename + trusted fromSha256 + approved toSha256 only.
 */
export function isAllowedMigrationRepair(input: {
	filename: string
	fromSha256: string
	toSha256: string
	repairs: ReadonlyArray<MigrationRepair>
}): boolean {
	if (input.fromSha256 === input.toSha256) {
		return false
	}
	return input.repairs.some(
		(repair) =>
			repair.filename === input.filename &&
			repair.fromSha256 === input.fromSha256 &&
			repair.toSha256 === input.toSha256,
	)
}

export function checkMigrationLedger(
	files: ReadonlyArray<MigrationLedgerEntry>,
	ledger: MigrationLedger,
	trustedHistory: TrustedMigrationHistory | null = null,
	repairs: ReadonlyArray<MigrationRepair> = [],
): MigrationFilenameCheckResult {
	const filenames = files.map(({ filename }) => filename)
	const filenameResult = checkMigrationFilenames(filenames)
	const errors = [...filenameResult.errors]
	const ledgerFilenames = ledger.migrations.map(({ filename }) => filename)
	const ledgerFilenameResult = checkMigrationFilenames(ledgerFilenames)

	const baselineCount = migrationLedgerBaseline.count
	const baselineMaximumPrefix = migrationLedgerBaseline.maximumPrefix
	if (ledger.migrations.length < baselineCount) {
		errors.push(
			`Migration ledger contains ${String(ledger.migrations.length)} entries but its frozen baseline requires ${String(baselineCount)}.`,
		)
	} else {
		const baselineEntries = ledger.migrations.slice(0, baselineCount)
		const actualBaselineSha256 = getBaselineSha256(baselineEntries)
		if (actualBaselineSha256 !== expectedMigrationBaselineSha256) {
			errors.push(
				`Migration ledger baseline entries changed (expected digest ${expectedMigrationBaselineSha256}, received ${actualBaselineSha256}). Baseline entries cannot be edited, renamed, or deleted.`,
			)
		}
		const actualBaselineMaximum = getMaxMigrationPrefix(
			baselineEntries.map(({ filename }) => filename),
		)
		if (actualBaselineMaximum !== baselineMaximumPrefix) {
			errors.push(
				`Migration ledger baseline maximum is ${String(actualBaselineMaximum)}, not the frozen ${String(baselineMaximumPrefix)}.`,
			)
		}
	}

	if (!ledgerFilenameResult.ok) {
		errors.push(
			...ledgerFilenameResult.errors.map((error) => `Ledger: ${error}`),
		)
	}

	for (const entry of ledger.migrations.slice(baselineCount)) {
		const parsed = parseMigrationFilename(entry.filename)
		if (parsed && Number(parsed.prefix) <= baselineMaximumPrefix) {
			errors.push(
				`Migration "${entry.filename}" was added at or below frozen baseline maximum ${formatMigrationPrefix(baselineMaximumPrefix)}. Additions must use a higher prefix.`,
			)
		}
	}

	const isCrossEpochTrustedHistory =
		trustedHistory !== null &&
		trustedHistory.ledgerBaselineSha256 !== null &&
		trustedHistory.ledgerBaselineSha256 !== expectedMigrationBaselineSha256
	const comparableTrustedHistory = isCrossEpochTrustedHistory
		? null
		: trustedHistory
	const fallbackEntries = ledger.migrations.slice(0, baselineCount)
	const trustedFiles = comparableTrustedHistory?.files ?? fallbackEntries
	const trustedLedgerEntries =
		comparableTrustedHistory?.ledgerEntries ?? fallbackEntries
	const trustedMaximumPrefix = getMaxMigrationPrefix(
		trustedFiles.map(({ filename }) => filename),
	)

	if (
		!trustedHistory &&
		(ledger.migrations.length > baselineCount || files.length > baselineCount)
	) {
		errors.push(
			'Cannot verify post-baseline migration history because no trusted Git base is available. Fetch origin/main history (CI uses fetch-depth: 0) and rerun validation.',
		)
	}

	const filesByName = new Map(files.map((entry) => [entry.filename, entry]))
	const ledgerByName = new Map(
		ledger.migrations.map((entry) => [entry.filename, entry]),
	)

	for (const trustedEntry of trustedLedgerEntries) {
		const currentEntry = ledgerByName.get(trustedEntry.filename)
		const repaired =
			currentEntry !== undefined &&
			currentEntry.filename === trustedEntry.filename &&
			isAllowedMigrationRepair({
				filename: trustedEntry.filename,
				fromSha256: trustedEntry.sha256,
				toSha256: currentEntry.sha256,
				repairs,
			})
		if (
			!currentEntry ||
			currentEntry.filename !== trustedEntry.filename ||
			(currentEntry.sha256 !== trustedEntry.sha256 && !repaired)
		) {
			errors.push(
				`Migration ledger history from ${comparableTrustedHistory?.ref ?? 'the frozen bootstrap baseline'} changed at "${trustedEntry.filename}". Historical ledger entries cannot be edited, renamed, or deleted.`,
			)
		}
	}

	for (const entry of ledger.migrations) {
		const file = filesByName.get(entry.filename)
		if (!file) {
			errors.push(
				`Ledgered migration "${entry.filename}" is missing. Applied migrations cannot be deleted or renamed.`,
			)
		} else if (file.sha256 !== entry.sha256) {
			errors.push(
				`Ledgered migration "${entry.filename}" was modified (expected sha256 ${entry.sha256}, received ${file.sha256}). Applied migrations are immutable.`,
			)
		}
	}
	for (const file of files) {
		if (!ledgerByName.has(file.filename)) {
			errors.push(
				`Migration "${file.filename}" has no ledger entry. After choosing a prefix above the ledger maximum, add ${migrationLedgerEntryPath(file.filename)} containing ${file.sha256}.`,
			)
		}
	}

	const trustedFilesByName = new Map(
		trustedFiles.map((entry) => [entry.filename, entry]),
	)
	for (const trustedFile of trustedFiles) {
		const currentFile = filesByName.get(trustedFile.filename)
		if (!currentFile) {
			errors.push(
				`Migration "${trustedFile.filename}" exists in trusted history ${comparableTrustedHistory?.ref ?? 'the frozen bootstrap baseline'} but is missing from the checkout.`,
			)
		} else if (
			currentFile.sha256 !== trustedFile.sha256 &&
			!isAllowedMigrationRepair({
				filename: trustedFile.filename,
				fromSha256: trustedFile.sha256,
				toSha256: currentFile.sha256,
				repairs,
			})
		) {
			errors.push(
				`Migration "${trustedFile.filename}" differs from trusted history ${comparableTrustedHistory?.ref ?? 'the frozen bootstrap baseline'}. Migration and ledger digests cannot be changed together.`,
			)
		}
	}
	for (const file of files) {
		if (trustedFilesByName.has(file.filename)) {
			continue
		}
		const parsed = parseMigrationFilename(file.filename)
		if (parsed && Number(parsed.prefix) <= trustedMaximumPrefix) {
			errors.push(
				`Migration "${file.filename}" is new relative to ${comparableTrustedHistory?.ref ?? 'the frozen bootstrap baseline'} but does not use a prefix above ${formatMigrationPrefix(trustedMaximumPrefix)}.`,
			)
		}
	}

	return {
		...filenameResult,
		ok: errors.length === 0,
		errors,
	}
}

function migrationLedgerEntryPath(filename: string) {
	return path.posix.join(
		defaultMigrationLedgerDir.replaceAll(path.sep, '/'),
		`${filename}${migrationLedgerEntrySuffix}`,
	)
}

function parseMigrationLedgerEntry(
	entryName: string,
	content: string,
	location: string,
): MigrationLedgerEntry {
	const sha256 = content.trim()
	if (
		!entryName.endsWith(migrationLedgerEntrySuffix) ||
		entryName.length === migrationLedgerEntrySuffix.length ||
		!/^[a-f0-9]{64}$/.test(sha256)
	) {
		throw new Error(
			`Invalid migration ledger entry ${location}: expected <migration>.sql${migrationLedgerEntrySuffix} holding one lowercase sha256 digest.`,
		)
	}
	return {
		filename: entryName.slice(0, -migrationLedgerEntrySuffix.length),
		sha256,
	}
}

function sortLedgerEntries(entries: Array<MigrationLedgerEntry>) {
	return entries.sort((left, right) =>
		left.filename < right.filename
			? -1
			: left.filename > right.filename
				? 1
				: 0,
	)
}

export async function readMigrationLedger(
	ledgerDir: string = defaultMigrationLedgerDir,
): Promise<MigrationLedger> {
	const entries = await readdir(ledgerDir, { withFileTypes: true })
	const migrations = await Promise.all(
		entries.map(async (entry) => {
			const location = path.join(ledgerDir, entry.name)
			if (!entry.isFile()) {
				throw new Error(
					`Invalid migration ledger entry ${location}: not a file.`,
				)
			}
			return parseMigrationLedgerEntry(
				entry.name,
				await readFile(location, 'utf8'),
				location,
			)
		}),
	)
	return { migrations: sortLedgerEntries(migrations) }
}

async function gitOutput(
	args: ReadonlyArray<string>,
	options: { trim?: boolean } = {},
): Promise<string | null> {
	try {
		const { stdout } = await execFileAsync('git', [...args], {
			encoding: 'utf8',
		})
		return options.trim === false ? stdout : stdout.trim()
	} catch {
		return null
	}
}

export async function resolveTrustedMigrationBase(
	options: TrustedMigrationBaseOptions = {},
): Promise<string | null> {
	const env = options.env ?? process.env
	const git = options.git ?? gitOutput
	const head = await git(['rev-parse', 'HEAD^{commit}'])
	if (!head) {
		return null
	}

	const explicitCandidates = [
		env.MIGRATION_VALIDATION_BASE,
		env.GITHUB_BASE_REF ? `origin/${env.GITHUB_BASE_REF}` : undefined,
	].filter((candidate): candidate is string => Boolean(candidate))
	for (const candidate of explicitCandidates) {
		const commit = await git(['rev-parse', `${candidate}^{commit}`])
		if (commit && commit !== head) {
			return commit
		}
	}

	for (const candidate of ['origin/main', 'main']) {
		const mergeBase = await git(['merge-base', 'HEAD', candidate])
		if (mergeBase && mergeBase !== head) {
			return mergeBase
		}
	}

	const firstParent = await git(['rev-parse', 'HEAD^1'])
	return firstParent && firstParent !== head ? firstParent : null
}

async function readTrustedMigrationFiles(ref: string) {
	const migrationRoot = defaultMigrationsDir.replaceAll(path.sep, '/')
	const listing = await gitOutput(
		['ls-tree', '-rlz', ref, '--', migrationRoot],
		{ trim: false },
	)
	if (listing === null) {
		throw new Error(`Could not read migrations from trusted Git ref ${ref}.`)
	}
	// Read the SQL blobs independently of the ledger. A separate git show per
	// migration can start hundreds of processes at once.
	const blobs = listing
		.split('\0')
		.filter((line) => line.endsWith('.sql'))
		.map((line) => {
			const [, oid, length, file] =
				/^[0-7]+ blob ([a-f0-9]+) +(\d+)\t(.+)$/s.exec(line) ?? []
			if (
				!oid ||
				!length ||
				!file ||
				path.posix.dirname(file) !== migrationRoot
			)
				throw new Error(`Invalid migration entry at trusted Git ref ${ref}.`)
			const size = Number(length)
			return {
				filename: path.posix.basename(file),
				oid,
				size,
				header: `${oid} blob ${size}\n`,
			}
		})
	if (!blobs.length) return []
	// cat-file returns the header, exactly size bytes, and a separator LF.
	// Decode each blob only after checking those byte boundaries.
	const bytes = blobs.reduce(
		(n, blob) => n + blob.header.length + blob.size + 1,
		0,
	)
	const batch = execFileSync('git', ['cat-file', '--batch', '--buffer'], {
		input: blobs.map(({ oid }) => oid + '\n').join(''),
		maxBuffer: bytes,
	})
	let offset = 0
	const files = blobs.map(({ filename, header, size }) => {
		const start = offset + header.length
		const end = start + size
		if (batch.toString('utf8', offset, start) !== header || batch[end] !== 0x0a)
			throw new Error(
				`Could not read migration "${filename}" from trusted Git ref ${ref}.`,
			)
		offset = end + 1
		return {
			filename,
			sha256: hashMigrationContent(batch.subarray(start, end)),
		}
	})
	return sortLedgerEntries(files)
}

export async function readTrustedMigrationHistory(
	ref: string,
): Promise<TrustedMigrationHistory> {
	const files = await readTrustedMigrationFiles(ref)
	const trustedLedger = await readTrustedMigrationLedger(ref)
	const ledgerEntries = trustedLedger?.migrations ?? files
	const ledgerBaselineSha256 = trustedLedger?.baselineSha256 ?? null
	return { ref, files, ledgerEntries, ledgerBaselineSha256 }
}

/**
 * The ledger at a trusted ref: the per-file directory, else the legacy
 * single-file ledger (refs from before #4675), else null.
 * Permanent: stored data or clients from before this change still exist.
 */
async function readTrustedMigrationLedger(ref: string): Promise<{
	migrations: Array<MigrationLedgerEntry>
	baselineSha256: string
} | null> {
	const ledgerRoot = defaultMigrationLedgerDir.replaceAll(path.sep, '/')
	const listing = await gitOutput([
		'ls-tree',
		'--name-only',
		ref,
		'--',
		`${ledgerRoot}/`,
	])
	const entryPaths =
		listing?.split('\n').filter((line) => line.length > 0) ?? []
	if (entryPaths.length > 0) {
		// One `git grep` reads every entry instead of one `git show` per file.
		const output = await gitOutput(
			['grep', '--no-color', '-I', '-e', '.', ref, '--', `${ledgerRoot}/`],
			{ trim: false },
		)
		const contents = new Map<string, string>()
		const linePrefix = `${ref}:`
		for (const line of output?.split('\n') ?? []) {
			if (!line.startsWith(linePrefix)) continue
			const rest = line.slice(linePrefix.length)
			const separator = rest.lastIndexOf(':')
			if (separator === -1) continue
			contents.set(rest.slice(0, separator), rest.slice(separator + 1))
		}
		const migrations = sortLedgerEntries(
			entryPaths.map((entryPath) =>
				parseMigrationLedgerEntry(
					path.posix.basename(entryPath),
					contents.get(entryPath) ?? '',
					`${entryPath} at trusted Git ref ${ref}`,
				),
			),
		)
		return {
			migrations,
			baselineSha256: getBaselineSha256(
				migrations.slice(0, migrationLedgerBaseline.count),
			),
		}
	}
	const legacyJson = await gitOutput(
		['show', `${ref}:${legacyMigrationLedgerPath.replaceAll(path.sep, '/')}`],
		{ trim: false },
	)
	if (legacyJson === null) return null
	const parsed: unknown = JSON.parse(legacyJson)
	if (!isLegacyMigrationLedger(parsed)) {
		throw new Error(
			`Invalid migration ledger structure at trusted Git ref ${ref}.`,
		)
	}
	return {
		migrations: parsed.migrations,
		baselineSha256: parsed.baselineSha256,
	}
}

export async function readMigrationRepairs(
	repairsPath: string = defaultMigrationRepairsPath,
): Promise<ReadonlyArray<MigrationRepair>> {
	let raw: string
	try {
		raw = await readFile(repairsPath, 'utf8')
	} catch (error) {
		if (
			error &&
			typeof error === 'object' &&
			'code' in error &&
			error.code === 'ENOENT'
		) {
			return []
		}
		throw error
	}
	const parsed: unknown = JSON.parse(raw)
	if (!isMigrationRepairsFile(parsed)) {
		throw new Error(`Invalid migration repairs file at ${repairsPath}.`)
	}
	return parsed.repairs
}

export async function checkMigrationsDirectory(
	migrationsDir: string = defaultMigrationsDir,
	ledgerDir: string = defaultMigrationLedgerDir,
	repairsPath: string = defaultMigrationRepairsPath,
): Promise<
	MigrationFilenameCheckResult & { trustedFilenames: ReadonlyArray<string> }
> {
	const directoryEntries = await readdir(migrationsDir, {
		withFileTypes: true,
	})
	const filenames = directoryEntries
		.filter((entry) => entry.isFile())
		.map(({ name }) => name)
	const rawFiles = await Promise.all(
		filenames.map(async (filename) => {
			const content = await readFile(path.join(migrationsDir, filename))
			return {
				filename,
				sha256: hashMigrationContent(content),
				content: content.toString('utf8'),
			}
		}),
	)
	const files = rawFiles.map(({ filename, sha256 }) => ({ filename, sha256 }))
	const ledger = await readMigrationLedger(ledgerDir)
	const repairs = await readMigrationRepairs(repairsPath)
	const trustedBase = await resolveTrustedMigrationBase()
	const trustedHistory = trustedBase
		? await readTrustedMigrationHistory(trustedBase)
		: null
	const ledgerResult = checkMigrationLedger(
		files,
		ledger,
		trustedHistory,
		repairs,
	)
	const ownerColumnErrors = checkNewMigrationOwnerColumnNames({
		files: rawFiles,
		minPrefix: ownerColumnNamingEnforcementStartPrefix,
	})
	const referenceErrors = await checkRepositoryMigrationFilenameReferences()
	const errors = [
		...ledgerResult.errors,
		...ownerColumnErrors,
		...referenceErrors,
	]
	return {
		...ledgerResult,
		trustedFilenames: trustedHistory?.files.map((file) => file.filename) ?? [],
		ok: errors.length === 0,
		errors,
	}
}

/**
 * Returns the `rank`-th prefix (1-based, default 1) at or above `nextPrefix`
 * that no claim uses. Several pull requests renumbering away from one
 * contested prefix take distinct ranks so they do not collide again.
 */
export function suggestFreeMigrationPrefix(input: {
	nextPrefix: string
	claimedPrefixes: ReadonlyArray<string>
	rank?: number
}): string | null {
	if (!/^\d{4}$/.test(input.nextPrefix)) return null
	const claimed = new Set(
		input.claimedPrefixes.filter((prefix) => /^\d{4}$/.test(prefix)),
	)
	let remaining = Math.max(1, Math.floor(input.rank ?? 1))
	let prefix = Number(input.nextPrefix)
	while (prefix <= 9999) {
		if (!claimed.has(formatMigrationPrefix(prefix))) {
			remaining -= 1
			if (remaining === 0) return formatMigrationPrefix(prefix)
		}
		prefix += 1
	}
	return null
}

export type OpenPullRequestMigrationOverlap = {
	prefix: string
	pullNumbers: Array<number>
}

export type OpenPullRequestMigrationAdvisory = {
	suggestedPrefix: string
	lines: Array<string>
	warning: string | null
	/**
	 * New migration prefixes this checkout uses that other open PRs also claim.
	 * Skipped scans never report overlaps.
	 */
	overlaps: Array<OpenPullRequestMigrationOverlap>
	/**
	 * The overlaps this checkout must give up (#3592). Tie-break: the
	 * lowest-numbered open pull request keeps a contested prefix, so only the
	 * higher-numbered side of a collision renumbers. A base-branch checkout
	 * (push to main) never yields. Unknown PR numbers stay conservative and
	 * yield every overlap. Pull request checks fail when this is non-empty.
	 */
	blockingOverlaps: Array<OpenPullRequestMigrationOverlap>
}

/**
 * Lists prefixes claimed by other open pull requests and suggests the lowest
 * prefix at or above the local next that none of them use. Gaps stay allowed.
 * Missing auth is silent. A GitHub failure is a warning, not a check failure.
 * Pull request checks fail on `blockingOverlaps` only.
 */
export function formatOpenPullRequestMigrationAdvisory(input: {
	migrationsDir: string
	localFilenames: ReadonlyArray<string>
	/** Exact files already in trusted history cannot be renumbered for another PR. */
	trustedFilenames?: ReadonlyArray<string>
	localNextPrefix: string
	scan: OpenPullRequestFileScan
	/** This checkout's open pull request number, when known. */
	currentPullNumber?: number | null
	/** True for base-branch checkouts (push to main), which keep every prefix. */
	isBaseBranchCheckout?: boolean
}): OpenPullRequestMigrationAdvisory {
	switch (input.scan.status) {
		case 'skipped':
			return skippedMigrationPrefixAdvisory(input.localNextPrefix, input.scan)
		case 'ok':
			return claimedMigrationPrefixAdvisory({
				migrationsDir: input.migrationsDir,
				localFilenames: input.localFilenames.filter(
					(filename) => !input.trustedFilenames?.includes(filename),
				),
				localNextPrefix: input.localNextPrefix,
				scan: input.scan,
				currentPullNumber: input.currentPullNumber ?? null,
				isBaseBranchCheckout: input.isBaseBranchCheckout ?? false,
			})
		default: {
			const neverScan: never = input.scan
			throw new Error(`Unhandled open pull request scan: ${String(neverScan)}`)
		}
	}
}

function skippedMigrationPrefixAdvisory(
	localNextPrefix: string,
	scan: Extract<OpenPullRequestFileScan, { status: 'skipped' }>,
): OpenPullRequestMigrationAdvisory {
	switch (scan.reason) {
		case 'no-token':
		case 'no-repository':
			return {
				suggestedPrefix: localNextPrefix,
				lines: [],
				warning: null,
				overlaps: [],
				blockingOverlaps: [],
			}
		case 'unauthorized':
		case 'error':
			return {
				suggestedPrefix: localNextPrefix,
				lines: [],
				warning: `Open pull request migration prefix scan skipped: ${withoutTrailingPeriod(scan.detail ?? scan.reason)}.`,
				overlaps: [],
				blockingOverlaps: [],
			}
		default: {
			const neverReason: never = scan.reason
			throw new Error(`Unhandled scan skip: ${String(neverReason)}`)
		}
	}
}

function claimedMigrationPrefixAdvisory(input: {
	migrationsDir: string
	localFilenames: ReadonlyArray<string>
	localNextPrefix: string
	scan: Extract<OpenPullRequestFileScan, { status: 'ok' }>
	currentPullNumber: number | null
	isBaseBranchCheckout: boolean
}): OpenPullRequestMigrationAdvisory {
	const claims = prefixesFromFileClaims(input.scan.claims)
	const claimedPrefixes = claims.flatMap((claim) => claim.prefixes)
	const grouped = groupClaimedPrefixes(claims)
	const localPrefixes = new Set(
		input.localFilenames.flatMap((filename) => {
			const parsed = parseMigrationFilename(filename)
			return parsed ? [parsed.prefix] : []
		}),
	)
	const overlaps = grouped.filter((group) => localPrefixes.has(group.prefix))
	const blockingOverlaps = overlaps.filter((group) =>
		mustYieldMigrationPrefix({
			group,
			currentPullNumber: input.currentPullNumber,
			isBaseBranchCheckout: input.isBaseBranchCheckout,
		}),
	)
	const keptOverlaps = overlaps.filter(
		(group) => !blockingOverlaps.includes(group),
	)
	const suggestedPrefix = suggestFreeMigrationPrefix({
		nextPrefix: input.localNextPrefix,
		claimedPrefixes,
		rank: renumberRank({
			blockingOverlaps,
			currentPullNumber: input.currentPullNumber,
		}),
	})
	if (suggestedPrefix === null) {
		return {
			suggestedPrefix: input.localNextPrefix,
			lines: [],
			warning:
				'No free 4-digit migration prefix remains. The ledger result is unchanged.',
			overlaps: [],
			blockingOverlaps: [],
		}
	}
	if (claims.length === 0) {
		return {
			suggestedPrefix,
			lines: [],
			warning: formatOversizedPullRequestsWarning(
				'Open pull request migration prefix',
				input.scan.oversizedPullNumbers,
			),
			overlaps: [],
			blockingOverlaps: [],
		}
	}
	const lines = [
		`Open pull requests claim migration prefixes in ${input.migrationsDir}:`,
		...grouped.map((group) => `  ${group.prefix}: ${formatPullNumbers(group)}`),
	]
	if (blockingOverlaps.length > 0) {
		lines.push(
			'This checkout uses prefixes also claimed by open pull requests:',
			...blockingOverlaps.map(
				(group) => `  ${group.prefix}: ${formatPullNumbers(group)}`,
			),
			`Rename to the next free prefix ${suggestedPrefix} (for example, ${suggestedPrefix}-your-change.sql) before merging.`,
		)
		if (input.currentPullNumber !== null) {
			lines.push(
				`The lowest-numbered open pull request keeps a contested prefix, so #${String(input.currentPullNumber)} renumbers.`,
			)
		}
	}
	if (keptOverlaps.length > 0) {
		lines.push(
			input.isBaseBranchCheckout
				? 'This checkout already ships prefixes that open pull requests also claim; those pull requests must renumber:'
				: 'This checkout keeps contested prefixes (lowest open pull request number wins); these pull requests must renumber:',
			...keptOverlaps.map(
				(group) => `  ${group.prefix}: ${formatPullNumbers(group)}`,
			),
		)
	}
	if (suggestedPrefix !== input.localNextPrefix) {
		lines.push(
			`Next prefix free of this checkout and those claims: ${suggestedPrefix}.`,
		)
	}
	return {
		suggestedPrefix,
		lines,
		warning: formatOversizedPullRequestsWarning(
			'Open pull request migration prefix',
			input.scan.oversizedPullNumbers,
		),
		overlaps,
		blockingOverlaps,
	}
}

/**
 * Deterministic tie-break for a prefix both this checkout and other open pull
 * requests claim: the lowest pull request number keeps it. Base-branch
 * checkouts already shipped the prefix and never yield. Without a known pull
 * request number the checkout yields (conservative).
 */
export function mustYieldMigrationPrefix(input: {
	group: OpenPullRequestMigrationOverlap
	currentPullNumber: number | null
	isBaseBranchCheckout: boolean
}): boolean {
	if (input.isBaseBranchCheckout) return false
	const currentPullNumber = input.currentPullNumber
	if (currentPullNumber === null) return true
	return input.group.pullNumbers.some((number) => number < currentPullNumber)
}

/**
 * How many lower-numbered claimants outrank this checkout on its most
 * contested prefix. Rank N takes the N-th free prefix so several pull
 * requests renumbering away from one prefix land on distinct prefixes.
 */
function renumberRank(input: {
	blockingOverlaps: ReadonlyArray<OpenPullRequestMigrationOverlap>
	currentPullNumber: number | null
}): number {
	const currentPullNumber = input.currentPullNumber
	if (currentPullNumber === null) return 1
	let rank = 1
	for (const group of input.blockingOverlaps) {
		const lower = group.pullNumbers.filter(
			(number) => number < currentPullNumber,
		).length
		rank = Math.max(rank, lower)
	}
	return rank
}

function prefixesFromFileClaims(
	claims: ReadonlyArray<OpenPullRequestFileClaim>,
) {
	const parsed: Array<{ number: number; prefixes: Array<string> }> = []
	for (const claim of claims) {
		const prefixes = [
			...new Set(
				claim.filenames.flatMap((filename) => {
					const prefix = parseMigrationFilename(
						path.posix.basename(filename),
					)?.prefix
					return prefix ? [prefix] : []
				}),
			),
		].sort()
		if (prefixes.length === 0) continue
		parsed.push({ number: claim.number, prefixes })
	}
	return parsed
}

function groupClaimedPrefixes(
	claims: ReadonlyArray<{ number: number; prefixes: ReadonlyArray<string> }>,
) {
	const byPrefix = new Map<string, Set<number>>()
	for (const claim of claims) {
		for (const prefix of claim.prefixes) {
			const pullNumbers = byPrefix.get(prefix) ?? new Set<number>()
			pullNumbers.add(claim.number)
			byPrefix.set(prefix, pullNumbers)
		}
	}
	return [...byPrefix.entries()]
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([prefix, pullNumbers]) => ({
			prefix,
			pullNumbers: [...pullNumbers].sort((left, right) => left - right),
		}))
}

function formatPullNumbers(group: { pullNumbers: ReadonlyArray<number> }) {
	return group.pullNumbers.map((number) => `#${String(number)}`).join(', ')
}

/**
 * Open-PR prefix overlaps fail only pull request checks (and local runs, which
 * have no GitHub event). Pushes to main and manual dispatches print the
 * advisory: the merged tree is still protected by the duplicate-prefix check,
 * and the pull request that must renumber fails its own check instead.
 */
export function shouldEnforceOpenPullRequestOverlaps(
	env: NodeJS.ProcessEnv = process.env,
): boolean {
	const eventName = env.GITHUB_EVENT_NAME?.trim()
	if (!eventName) return true
	return isPullRequestEventName(eventName)
}

function isPullRequestEventName(eventName: string) {
	return eventName === 'pull_request' || eventName === 'pull_request_target'
}

export function isBaseBranchCheckout(env: NodeJS.ProcessEnv) {
	const eventName = env.GITHUB_EVENT_NAME?.trim()
	return Boolean(eventName) && !isPullRequestEventName(eventName ?? '')
}

/**
 * Migration filenames on the mainline ref. The trusted base can predate main
 * (an older `pull_request.base.sha`, or HEAD^1 when HEAD is main), and files
 * main already ships are never this checkout's to renumber.
 */
export async function readMainlineMigrationFilenames(
	options: TrustedMigrationBaseOptions & { migrationsDir?: string } = {},
): Promise<Array<string>> {
	const env = options.env ?? process.env
	const git = options.git ?? gitOutput
	const migrationRoot = (options.migrationsDir ?? defaultMigrationsDir)
		.replaceAll(path.sep, '/')
		.replace(/\/+$/, '')
	const candidates = [
		env.GITHUB_BASE_REF ? `origin/${env.GITHUB_BASE_REF}` : undefined,
		'origin/main',
		'main',
	].filter((candidate): candidate is string => Boolean(candidate))
	for (const ref of candidates) {
		const output = await git([
			'ls-tree',
			'--name-only',
			`${ref}:${migrationRoot}`,
		])
		if (output === null) continue
		return output.split('\n').filter((name) => name.endsWith('.sql'))
	}
	return []
}

export async function main(
	migrationsDir: string = defaultMigrationsDir,
	env: NodeJS.ProcessEnv = process.env,
	argv: ReadonlyArray<string> = process.argv.slice(2),
): Promise<void> {
	const result = await checkMigrationsDirectory(migrationsDir)
	const directoryEntries = await readdir(migrationsDir)
	const localFilenames = directoryEntries.filter((name) =>
		name.endsWith('.sql'),
	)
	const baseBranchCheckout = isBaseBranchCheckout(env)
	const currentPullNumber = baseBranchCheckout
		? null
		: resolveCurrentPullNumber(env, process.cwd())
	// Pre-commit passes this when no staged path touches migrations.
	const skipOpenPullRequests = argv.includes('--skip-open-pull-requests')
	// Advisory only: missing GitHub auth or an API error must not fail the ledger check.
	const advisory = formatOpenPullRequestMigrationAdvisory({
		migrationsDir,
		localFilenames,
		trustedFilenames: [
			...result.trustedFilenames,
			...(await readMainlineMigrationFilenames({ env, migrationsDir })),
		],
		localNextPrefix: result.nextPrefix,
		scan: skipOpenPullRequests
			? { status: 'ok', claims: [] }
			: await scanOpenPullRequestMigrationPrefixes({
					migrationsDir,
					env,
					currentPullNumber,
				}),
		currentPullNumber,
		isBaseBranchCheckout: baseBranchCheckout,
	})
	if (!result.ok) {
		console.error(
			`Migration filename check failed for ${migrationsDir} (${String(result.errors.length)} issue(s)):`,
		)
		for (const error of result.errors) {
			console.error(`  - ${error}`)
		}
		printMigrationPrefixAdvisory(advisory, console.error)
		process.exitCode = 1
		return
	}

	if (
		advisory.blockingOverlaps.length > 0 &&
		shouldEnforceOpenPullRequestOverlaps(env)
	) {
		console.error(
			`Migration prefix check failed for ${migrationsDir}: open pull requests claim the same prefix(es). Use ${advisory.suggestedPrefix}.`,
		)
		printMigrationPrefixAdvisory(advisory, console.error)
		process.exitCode = 1
		return
	}

	console.log(
		`Migration ledger ok: ${String(directoryEntries.length)} file(s) in ${migrationsDir} (next free prefix ${advisory.suggestedPrefix}).`,
	)
	printMigrationPrefixAdvisory(advisory, console.log)
}

function printMigrationPrefixAdvisory(
	advisory: OpenPullRequestMigrationAdvisory,
	write: (line: string) => void,
) {
	if (advisory.warning) console.warn(advisory.warning)
	for (const line of advisory.lines) write(line)
}

if (isExecutedDirectly(import.meta.url)) {
	await main()
}

function withoutTrailingPeriod(text: string) {
	return text.replace(/\.+$/u, '')
}
