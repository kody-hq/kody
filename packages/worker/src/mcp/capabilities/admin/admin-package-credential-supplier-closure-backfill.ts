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
import { collectStaticKodyPackageImportsFromFiles } from '#worker/package-runtime/static-kody-imports.ts'
import { servingCommitForSource } from '#worker/repo/serving-commit.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

type Version = { env: Env; sourceId: string; publishedCommit: string }

async function readStoredSourceFiles(input: Version) {
	const snapshot = await readPublishedSourceSnapshot({
		...input,
		maxBytes: 1024 * 1024,
	})
	if (
		!snapshot ||
		!isRecord(snapshot.files) ||
		Object.values(snapshot.files).some((file) => typeof file !== 'string')
	)
		return null
	return packageSourceFiles({
		source: {
			manifest_path: snapshot.manifestPath,
			source_root: snapshot.sourceRoot,
		},
		files: snapshot.files,
	})
}

async function repairVersion(input: Version, dryRun: boolean) {
	const raw = await readPublishedCredentialNeeds(input)
	if (raw === null) return 'skipped'
	const stored = readStoredCredentialNeeds(raw)
	if (!Array.isArray(raw) || !stored) return 'errors'
	// Remove when: the supplier closure backfill is retired. A declaring package
	// name alone cannot show which revision supplied an inherited need.
	if (
		stored.some(
			(need) => need.from && !need.supplier && need.kind !== 'secret-provider',
		)
	)
		return 'errors'

	const manifestSnapshot = await readPublishedSourceManifestSnapshot(input)
	const storedSource = manifestSnapshot?.manifestContent
		? null
		: await readStoredSourceFiles(input)
	const content =
		manifestSnapshot?.manifestContent || storedSource?.manifestContent
	if (!content) return 'skipped'
	const parsed: unknown = JSON.parse(content)
	if (
		!isRecord(parsed) ||
		!isRecord(parsed.kody) ||
		!isRecord(parsed.kody.credentials)
	)
		return 'skipped'
	const explicitKeys = Object.entries(parsed.kody.credentials).flatMap(
		([key, slot]) =>
			isRecord(slot) &&
			(slot.supplier === 'publisher' || slot.supplier === 'executor')
				? [key]
				: [],
	)
	if (explicitKeys.length === 0) return 'skipped'
	const { kody, name } = parseAuthoredPackageJson({
		content,
		mode: 'published',
	})
	if (kody.invalidCredentialSlots) return 'errors'
	const patch = new Map<
		string,
		{ supplier: 'publisher' | 'executor'; required?: boolean }
	>()
	for (const key of explicitKeys) {
		const slot = kody.credentials?.[key]
		const supplier = slot?.supplier
		if (!supplier) return 'errors'
		const matches = raw.filter((entry) => isRecord(entry) && entry.key === key)
		const entry: unknown = matches[0]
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
	// An own need can absorb the same key from a dependency without keeping
	// its provenance. Only a dependency-free source proves the patch is safe.
	const source = storedSource ?? (await readStoredSourceFiles(input))
	if (
		source?.manifestContent !== content ||
		(await collectStaticKodyPackageImportsFromFiles(source.files)).some(
			(imported) => imported.packageName !== name,
		)
	)
		return 'errors'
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
