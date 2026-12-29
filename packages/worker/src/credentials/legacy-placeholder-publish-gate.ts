import { scanMintedCalls } from '#worker/package-codemods/codemods/0010-detect-legacy-credential-patterns.ts'
import { forEachScannableModule } from './module-placeholder-scan.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { servingCommitForSource } from '#worker/repo/serving-commit.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { packageSourceFiles } from './credential-needs-closure.ts'
import {
	findExactServingRollback,
	readLegacyMigrationEvidence,
	readLegacyPlaceholderBaseline,
	scanLegacyPlaceholderSites,
} from './legacy-migration-sites.ts'

type SiteScan = { sites: Map<string, number>; complete: boolean }
type LegacyPlaceholderPolicy = { incompleteBaseline: 'warn' | 'block' }

const migrationHint =
	'Use credential(key) instead. Run adminPackageCodemodDryRun to review a migration.'

function decideLegacyPlaceholderPublish(
	next: SiteScan,
	serving: SiteScan | null,
	policy: LegacyPlaceholderPolicy = { incompleteBaseline: 'warn' },
) {
	if (next.complete && next.sites.size === 0) return null
	if (serving && !serving.complete) {
		return {
			block: policy.incompleteBaseline === 'block',
			message: `The serving commit could not be fully scanned for legacy credential placeholders. ${migrationHint}`,
		}
	}
	let added = 0
	for (const [site, count] of next.sites) {
		added += Math.max(0, count - (serving?.sites.get(site) ?? 0))
	}
	if (added > 0) {
		return {
			block: true,
			message: `Publish adds ${added} executable legacy credential placeholder site(s). ${migrationHint}`,
		}
	}
	return {
		block: false,
		message: `${next.complete ? 'This publish retains executable legacy credential placeholders.' : 'The proposed commit could not be fully scanned for legacy credential placeholders.'} ${migrationHint}`,
	}
}

async function checkPlaceholders(input: {
	env: Env
	source: EntitySourceRow
	files: Record<string, string>
	nextCommit?: string
}) {
	const { source } = input
	if (source.entity_kind !== 'package') return null
	const servingCommit = servingCommitForSource(source)
	const scan = async (allFiles: Record<string, string>): Promise<SiteScan> => {
		const { files, manifestContent } = packageSourceFiles({
			source,
			files: allFiles,
		})
		const { sites, complete } = await scanLegacyPlaceholderSites(files)
		return { sites, complete: manifestContent != null && complete }
	}
	const next = await scan(input.files)
	if (next.complete && next.sites.size === 0) {
		if (
			!servingCommit ||
			!input.nextCommit ||
			servingCommit === input.nextCommit
		)
			return null
		const { manifestContent } = packageSourceFiles(input)
		if (!manifestContent) return null
		try {
			const manifest = parseAuthoredPackageJson({
				content: manifestContent,
				mode: 'published',
			})
			if (!Object.keys(manifest.kody.credentials ?? {}).length) return null
		} catch {
			return null
		}
		const evidence = await readLegacyMigrationEvidence({
			...input,
			nextCommit: input.nextCommit,
		})
		if (
			evidence.status === 'unverifiable_baseline' ||
			(evidence.status === 'compared' && !evidence.complete)
		) {
			return {
				block: false,
				message:
					'The serving commit could not be verified for legacy credential migration. Existing credential resolution is unchanged.',
			}
		}
		return null
	}
	if (servingCommit && servingCommit === input.nextCommit)
		return decideLegacyPlaceholderPublish(next, next)
	let serving: SiteScan | null = null
	if (servingCommit) {
		serving = { sites: new Map(), complete: false }
		try {
			const snapshot = await readLegacyPlaceholderBaseline({
				env: input.env,
				source,
				servingCommit,
			})
			if (snapshot) serving = await scan(snapshot.files)
		} catch (error) {
			reportHandledError('legacy-placeholder-publish-baseline', error)
		}
	}
	const decision = decideLegacyPlaceholderPublish(next, serving)
	if (
		decision?.block &&
		next.complete &&
		(await findExactServingRollback(input)).kind === 'match'
	) {
		return {
			block: false,
			message: `This publish restores a previously serving source snapshot. ${migrationHint}`,
		}
	}
	return decision
}

export function legacyPlaceholderPublishNotice(
	result: Awaited<ReturnType<typeof checkLegacyPlaceholderPublish>>,
) {
	if (result?.block) throw new McpCallerError(result.message)
	return result?.message ?? null
}

export async function checkLegacyPlaceholderPublish(input: {
	env: Env
	source: EntitySourceRow
	files: Record<string, string>
	nextCommit?: string
}) {
	const result = await checkPlaceholders(input)
	if (result?.block || input.source.entity_kind !== 'package') return result
	const { files } = packageSourceFiles(input)
	let legacy = false
	await forEachScannableModule(files, (_path, ast) => {
		if (ast)
			scanMintedCalls(ast, (_offset, isLegacy) => {
				legacy ||= isLegacy
			})
	})
	if (!legacy) return result
	return {
		block: false,
		message: [
			result?.message,
			"Sealed token strings are deprecated. Use tokenFormat: 'client' and client.fetch().",
		]
			.filter(Boolean)
			.join(' '),
	}
}
