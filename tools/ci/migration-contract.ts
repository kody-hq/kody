import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
	defaultKnownMigrationDirectories,
	resolveTrustedMigrationBase,
} from '../check-migrations.ts'
import { isExecutedDirectly } from '../node-runtime.ts'

const sqlToken =
	/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[\w$]+|[^\s]/g

export function isContractMigration(sql: string) {
	const tokens = (sql.match(sqlToken) ?? [])
		.filter((token) => !token.startsWith('--') && !token.startsWith('/*'))
		.map((token) => token.toUpperCase())
	return tokens.some(
		(token, index) =>
			(token === 'DROP' &&
				['TABLE', 'COLUMN'].includes(tokens[index + 1] ?? '')) ||
			(token === 'ALTER' &&
				tokens[index + 1] === 'TABLE' &&
				['RENAME', 'DROP'].includes(
					tokens[index + (tokens[index + 3] === '.' ? 5 : 3)] ?? '',
				)),
	)
}

function git(...args: ReadonlyArray<string>) {
	return execFileSync('git', [...args], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	}).trim()
}

export function isRecordedSoak(value: unknown, trustedAt: number) {
	if (!value || typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	const start =
		typeof record.startedAt === 'string' ? Date.parse(record.startedAt) : NaN
	const end =
		typeof record.endedAt === 'string' ? Date.parse(record.endedAt) : NaN
	return (
		typeof record.dualAccept === 'string' &&
		record.dualAccept.trim().length > 0 &&
		typeof record.evidence === 'string' &&
		/^https:\/\/[^\s]+$/.test(record.evidence) &&
		Number.isFinite(start) &&
		Number.isFinite(end) &&
		start < end &&
		end <= trustedAt
	)
}

function migrationSlug(filename: string) {
	return filename.replace(/^\d+-/, '')
}

export function findSoakRecordCandidates(
	migrationPath: string,
	baseSoakPaths: ReadonlyArray<string>,
): Array<string> {
	const normalized = migrationPath.replaceAll('\\', '/')
	const exact = `tools/migration-soaks/${normalized}.json`
	const dir = path.posix.dirname(normalized)
	const slug = migrationSlug(path.posix.basename(normalized))
	const prefixDir = `tools/migration-soaks/${dir}/`
	const matches: Array<string> = []
	const seen = new Set<string>()
	if (baseSoakPaths.includes(exact)) {
		matches.push(exact)
		seen.add(exact)
	}
	for (const candidate of baseSoakPaths) {
		if (seen.has(candidate)) continue
		if (!candidate.startsWith(prefixDir) || !candidate.endsWith('.json'))
			continue
		const candidateMigration = candidate.slice(
			prefixDir.length,
			-'.json'.length,
		)
		if (candidateMigration.includes('/')) continue
		if (migrationSlug(candidateMigration) === slug) {
			matches.push(candidate)
			seen.add(candidate)
		}
	}
	return matches
}

function listBaseSoakPaths(base: string): Array<string> {
	try {
		return git(
			'ls-tree',
			'-r',
			'--name-only',
			base,
			'--',
			'tools/migration-soaks',
		)
			.split('\n')
			.filter(Boolean)
	} catch {
		return []
	}
}

async function main() {
	const base = await resolveTrustedMigrationBase()
	if (!base)
		throw new Error('Migration contract check needs the trusted Git base.')
	const changed = new Set([
		...git(
			'diff',
			'--name-only',
			'--diff-filter=ACMR',
			base,
			'--',
			...defaultKnownMigrationDirectories,
		).split('\n'),
		...git(
			'ls-files',
			'--others',
			'--exclude-standard',
			'--',
			...defaultKnownMigrationDirectories,
		).split('\n'),
	])
	const trustedAt = Number(git('show', '-s', '--format=%ct', base)) * 1000
	const baseSoakPaths = listBaseSoakPaths(base)
	for (const file of changed) {
		if (!file.endsWith('.sql')) continue
		if (!isContractMigration(readFileSync(file, 'utf8'))) continue
		const recordPath = `tools/migration-soaks/${file}.json`
		const candidates = findSoakRecordCandidates(file, baseSoakPaths)
		const matched = candidates.some((candidate) => {
			try {
				const record: unknown = JSON.parse(git('show', `${base}:${candidate}`))
				return isRecordedSoak(record, trustedAt)
			} catch {
				// Only previously merged records can authorize a contract migration.
				return false
			}
		})
		if (!matched) {
			throw new Error(
				`Contract migration ${file} needs a recorded dual-accept soak at ${recordPath} (or a prefix-independent match for ${migrationSlug(path.posix.basename(file))}.json) on the trusted base.`,
			)
		}
	}
	console.log('Migration contract check passed.')
}

if (isExecutedDirectly(import.meta.url)) await main()
