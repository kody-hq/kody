import { isRecord } from '@kody-internal/shared/is-record.ts'
import { z } from 'zod'
import { packageSourceFiles } from '#worker/credentials/credential-needs-closure.ts'
import { readStoredCredentialNeeds } from '#worker/credentials/credential-needs.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	readPublishedCredentialNeeds,
	readPublishedSourceManifestSnapshot,
	readPublishedSourceSnapshot,
	writePublishedCredentialNeeds,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { servingCommitForSource } from '#worker/repo/serving-commit.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

type Version = { env: Env; sourceId: string; publishedCommit: string }

async function repairVersion(input: Version, dryRun: boolean) {
	const manifestSnapshot = await readPublishedSourceManifestSnapshot(input)
	let content = manifestSnapshot?.manifestContent
	if (!content) {
		const snapshot = await readPublishedSourceSnapshot({
			...input,
			maxBytes: 1024 * 1024,
		})
		if (snapshot) {
			content =
				packageSourceFiles({
					source: {
						manifest_path: snapshot.manifestPath,
						source_root: snapshot.sourceRoot,
					},
					files: snapshot.files,
				}).manifestContent ?? undefined
		}
	}
	if (!content) return 'skipped'
	const parsed: unknown = JSON.parse(content)
	if (
		!isRecord(parsed) ||
		!isRecord(parsed.kody) ||
		!isRecord(parsed.kody.credentials)
	)
		return 'skipped'
	if (
		!Object.values(parsed.kody.credentials).some(
			(slot) =>
				isRecord(slot) &&
				(slot.supplier === 'publisher' || slot.supplier === 'executor'),
		)
	)
		return 'skipped'
	const { kody } = parseAuthoredPackageJson({ content, mode: 'published' })
	if (kody.invalidCredentialSlots) return 'errors'
	const suppliers = Object.entries(kody.credentials ?? {}).filter(
		([, slot]) => slot.supplier,
	)
	if (suppliers.length === 0) return 'skipped'
	const raw = await readPublishedCredentialNeeds(input)
	if (raw === null) return 'skipped'
	if (!Array.isArray(raw) || !readStoredCredentialNeeds(raw)) return 'errors'

	const patch = new Map<
		string,
		{ supplier: 'publisher' | 'executor'; required?: boolean }
	>()
	for (const [key, slot] of suppliers) {
		const matches = raw.filter((entry) => isRecord(entry) && entry.key === key)
		const entry: unknown = matches[0]
		const supplier = slot.supplier!
		if (
			matches.length !== 1 ||
			!isRecord(entry) ||
			entry.from ||
			entry.kind === 'secret-provider'
		)
			return 'errors'
		if (entry.supplier !== undefined && entry.supplier !== supplier)
			return 'errors'
		if (entry.ownerCredentialForVisitors && supplier !== 'publisher')
			return 'errors'
		const required = slot.required ?? true
		if (
			supplier === 'executor' &&
			entry.required !== undefined &&
			entry.required !== required
		)
			return 'errors'
		if (
			entry.supplier === supplier &&
			(supplier !== 'executor' || (entry.required !== false) === required)
		)
			continue
		patch.set(key, {
			supplier,
			...(supplier === 'executor' ? { required } : {}),
		})
	}
	if (patch.size === 0) return 'skipped'
	if (dryRun) return 'wouldUpdate'
	const needs = raw.map((entry: unknown) => {
		if (!isRecord(entry) || typeof entry.key !== 'string') return entry
		const fields = patch.get(entry.key)
		return fields ? { ...entry, ...fields } : entry
	})
	await writePublishedCredentialNeeds({ ...input, needs })
	return 'updated'
}

async function backfillPage(
	env: Env,
	{ cursor, limit, dryRun }: { cursor: number; limit: number; dryRun: boolean },
) {
	const { results } = await env.APP_DB.prepare(
		`SELECT s.id AS source_id, s.published_commit, s.serving_commit
			FROM saved_packages p
			JOIN entity_sources s ON s.id = p.source_id
				AND s.user_id = p.user_id AND s.entity_kind = 'package'
			WHERE s.published_commit IS NOT NULL${andLiveDeletedAtSql('p')}${andLiveDeletedAtSql('s')}
			ORDER BY p.id LIMIT ? OFFSET ?`,
	)
		.bind(limit + 1, cursor)
		.all<{
			source_id: string
			published_commit: string
			serving_commit: string | null
		}>()
	const counts = {
		scanned: 0,
		wouldUpdate: 0,
		updated: 0,
		skipped: 0,
		errors: 0,
	}
	for (const row of results.slice(0, limit)) {
		for (const publishedCommit of new Set([
			row.published_commit,
			servingCommitForSource(row) ?? row.published_commit,
		])) {
			counts.scanned++
			const result = await repairVersion(
				{ env, sourceId: row.source_id, publishedCommit },
				dryRun,
			).catch(() => ({ kind: 'unreadableVersion' }) as const)
			if (typeof result === 'string') counts[result]++
			else counts.errors++
		}
	}
	const complete = results.length <= limit
	return { counts, complete, nextCursor: complete ? null : cursor + limit }
}

const count = z.number().int().nonnegative()

export const adminPackageCredentialSupplierClosureBackfillCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminMutationCapabilityAccess,
		contextRuns: 'deny',
		allowTriggeredSiteAccess: false,
		idempotent: true,
		name: 'adminPackageCredentialSupplierClosureBackfill',
		description:
			'Repairs missing supplier fields in existing serving and latest credential closures using stored manifests only. Dry run by default. Start apply with no cursor, page to complete, then verify with a fresh dry run. Returns aggregate counts only.',
		keywords: ['admin', 'credentials', 'closure', 'supplier', 'backfill'],
		inputSchema: z.object({
			cursor: count.default(0),
			limit: z.number().int().min(1).max(10).default(5),
			dryRun: z.boolean().default(true),
		}),
		outputSchema: z.object({
			complete: z.boolean(),
			nextCursor: count.nullable(),
			counts: z.object({
				scanned: count,
				wouldUpdate: count,
				updated: count,
				skipped: count,
				errors: count,
			}),
		}),
		handler(args, ctx) {
			const input = {
				cursor: args.cursor ?? 0,
				limit: args.limit ?? 5,
				dryRun: args.dryRun ?? true,
			}
			const run = () => backfillPage(ctx.env, input)
			if (input.dryRun) return run()
			return auditAdminCapabilityInvocation(
				ctx,
				'adminPackageCredentialSupplierClosureBackfill',
				run,
				{
					resultOf: ({ counts }) => (counts.errors ? 'failure' : 'success'),
					successReason: ({ counts }) =>
						`scanned=${counts.scanned};updated=${counts.updated};skipped=${counts.skipped};errors=${counts.errors}`,
				},
			)
		},
	})
