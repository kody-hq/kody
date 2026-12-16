import { isRecord } from '@kody-internal/shared/is-record.ts'
import { z } from 'zod'
import { packageSourceFiles } from '#worker/credentials/credential-needs-closure.ts'
import { readStoredCredentialNeeds } from '#worker/credentials/credential-needs.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	readPublishedCredentialNeedsRevision,
	type PublishedCredentialNeedsRevision,
	readPublishedCredentialNeeds,
	readPublishedSourceManifestSnapshot,
	readPublishedSourceSnapshot,
	reconcilePublishedCredentialNeedsKv,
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
import {
	explicitCredentialSuppliers,
	hasCredentialSupplierMismatch,
	parseSupplierInventoryManifest,
} from './credential-supplier-inventory-counts.ts'

type Version = {
	env: Env
	userId: string
	sourceId: string
	publishedCommit: string
}

const maxBackfillSourceBytes = 16 * 1024 * 1024

const errorReason = z.enum([
	'invalidClosure',
	'closureReadError',
	'unverifiedInheritedNeeds',
	'manifestReadError',
	'invalidManifest',
	'invalidCredentialSlots',
	'ambiguousClosureEntry',
	'supplierConflict',
	'requiredConflict',
	'repairBlockedByProvenance',
	'sourceReadError',
	'importScanError',
	'pendingRevision',
	'writeError',
	'unexpectedError',
])
type ErrorReason = z.infer<typeof errorReason>
type RepairOutcome =
	| 'skipped'
	| 'wouldUpdate'
	| 'updated'
	| 'kvReconciled'
	| 'kvReconcileNeeded'
	| ErrorReason

async function attempt<T>(run: () => T | Promise<T>) {
	try {
		return { kind: 'success' as const, value: await run() }
	} catch {
		return { kind: 'failure' as const }
	}
}

function emptyErrorCounts() {
	return Object.fromEntries(
		errorReason.options.map((key) => [key, 0]),
	) as Record<ErrorReason, number>
}

function storedSourceFiles(
	snapshot: Awaited<ReturnType<typeof readPublishedSourceSnapshot>>,
) {
	if (!snapshot || !isRecord(snapshot.files)) return null
	return packageSourceFiles({
		source: {
			manifest_path: snapshot.manifestPath,
			source_root: snapshot.sourceRoot,
		},
		files: snapshot.files,
	})
}

async function repairVersion({
	input,
	dryRun,
	raw,
	stored,
	observedRevision,
	readManifestSnapshot,
	readSource,
}: {
	input: Version
	dryRun: boolean
	raw: Array<unknown>
	stored: NonNullable<ReturnType<typeof readStoredCredentialNeeds>>
	observedRevision: PublishedCredentialNeedsRevision
	readManifestSnapshot: () => ReturnType<
		typeof readPublishedSourceManifestSnapshot
	>
	readSource: () => Promise<ReturnType<typeof storedSourceFiles>>
}): Promise<RepairOutcome> {
	// Remove when: the supplier closure backfill is retired. A declaring package
	// name alone cannot show which revision supplied an inherited need.
	if (
		stored.some(
			(need) => need.from && !need.supplier && need.kind !== 'secret-provider',
		)
	)
		return 'unverifiedInheritedNeeds'

	const snapshot = await attempt(readManifestSnapshot)
	if (snapshot.kind === 'failure') return 'manifestReadError'
	const storedSource = snapshot.value?.manifestContent
		? null
		: await attempt(readSource)
	if (storedSource?.kind === 'failure') return 'sourceReadError'
	const content =
		snapshot.value?.manifestContent || storedSource?.value?.manifestContent
	if (!content) return 'skipped'
	const decoded = await attempt((): unknown => JSON.parse(content))
	if (decoded.kind === 'failure') return 'invalidManifest'
	const parsed = decoded.value
	if (
		!isRecord(parsed) ||
		!isRecord(parsed.kody) ||
		!isRecord(parsed.kody.credentials)
	)
		return 'skipped'
	const explicit = explicitCredentialSuppliers(parsed.kody.credentials)
	if (explicit.size === 0) return 'skipped'
	const manifest = await attempt(() =>
		parseAuthoredPackageJson({ content, mode: 'published' }),
	)
	if (manifest.kind === 'failure') return 'invalidManifest'
	const { kody, name } = manifest.value
	if (kody.invalidCredentialSlots) return 'invalidCredentialSlots'
	const patch = new Map<
		string,
		{ supplier: 'publisher' | 'executor'; required?: boolean }
	>()
	for (const key of explicit.keys()) {
		const slot = kody.credentials?.[key]
		const supplier = slot?.supplier
		if (!supplier) return 'invalidCredentialSlots'
		const matches = raw.filter((entry) => isRecord(entry) && entry.key === key)
		const entry: unknown = matches[0]
		if (
			matches.length !== 1 ||
			!isRecord(entry) ||
			entry.from ||
			entry.kind === 'secret-provider'
		)
			return 'ambiguousClosureEntry'
		if (entry.supplier !== undefined && entry.supplier !== supplier)
			return 'supplierConflict'
		if (entry.ownerCredentialForVisitors && supplier !== 'publisher')
			return 'supplierConflict'
		const required = slot.required ?? true
		if (
			supplier === 'executor' &&
			entry.required !== undefined &&
			entry.required !== required
		)
			return 'requiredConflict'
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
	if (patch.size === 0) {
		if (observedRevision?.current) return 'skipped'
		if (
			observedRevision?.complete === 0 &&
			observedRevision.payload_json !== JSON.stringify(raw)
		)
			return 'pendingRevision'
		if (dryRun) return 'wouldUpdate'
		const write = await attempt(() =>
			writePublishedCredentialNeeds({
				...input,
				needs: raw,
				observedRevision,
			}),
		)
		if (write.kind === 'failure') return 'writeError'
		return 'updated'
	}
	// An own need can absorb the same key from a dependency without keeping
	// its provenance. Only a dependency-free source proves the patch is safe.
	const source = storedSource ?? (await attempt(readSource))
	if (source.kind === 'failure') return 'sourceReadError'
	if (source.value?.manifestContent !== content)
		return 'repairBlockedByProvenance'
	const files = source.value.files
	const imports = await attempt(() =>
		collectStaticKodyPackageImportsFromFiles(files),
	)
	if (imports.kind === 'failure') return 'importScanError'
	if (imports.value.some((imported) => imported.packageName !== name))
		return 'repairBlockedByProvenance'
	const needs = raw.map((entry: unknown) => {
		if (!isRecord(entry) || typeof entry.key !== 'string') return entry
		const fields = patch.get(entry.key)
		return fields ? { ...entry, ...fields } : entry
	})
	const payload = JSON.stringify(needs)
	if (observedRevision?.current && observedRevision.payload_json === payload) {
		const result = await attempt(() =>
			reconcilePublishedCredentialNeedsKv(input, observedRevision, raw, dryRun),
		)
		return result.kind === 'success' ? result.value : 'writeError'
	}
	if (
		observedRevision?.complete === 0 &&
		observedRevision.payload_json !== payload
	)
		return 'pendingRevision'
	if (dryRun) return 'wouldUpdate'
	const write = await attempt(() =>
		writePublishedCredentialNeeds({ ...input, needs, observedRevision }),
	)
	return write.kind === 'failure' ? 'writeError' : 'updated'
}

async function inspectVersion(
	input: Version,
	dryRun: boolean,
): Promise<{
	outcome: RepairOutcome
	supplierMismatch?: boolean | null
}> {
	const revision = await attempt(() =>
		readPublishedCredentialNeedsRevision(input),
	)
	if (revision.kind === 'failure') return { outcome: 'closureReadError' }
	const closure = await attempt(() => readPublishedCredentialNeeds(input))
	if (closure.kind === 'failure') return { outcome: 'closureReadError' }
	const raw = closure.value
	if (raw === null) return { outcome: 'skipped' }
	const stored = readStoredCredentialNeeds(raw)
	if (!Array.isArray(raw) || !stored) return { outcome: 'invalidClosure' }

	let manifestRead:
		| ReturnType<typeof readPublishedSourceManifestSnapshot>
		| undefined
	let sourceRead: ReturnType<typeof readPublishedSourceSnapshot> | undefined
	const readManifestSnapshot = () =>
		(manifestRead ??= readPublishedSourceManifestSnapshot(input))
	const readSourceSnapshot = () =>
		(sourceRead ??= readPublishedSourceSnapshot({
			...input,
			maxBytes: maxBackfillSourceBytes,
		}))
	const readSource = async () => {
		const snapshot = await readSourceSnapshot()
		if (
			!snapshot ||
			!isRecord(snapshot.files) ||
			Object.values(snapshot.files).some((file) => typeof file !== 'string')
		)
			return null
		return storedSourceFiles(snapshot)
	}
	const outcome = await repairVersion({
		input,
		dryRun,
		raw,
		stored,
		observedRevision: revision.value,
		readManifestSnapshot,
		readSource,
	})
	const snapshot = await attempt(readManifestSnapshot)
	let manifest = parseSupplierInventoryManifest(snapshot.value?.manifestContent)
	if (!manifest) {
		const source = await attempt(() =>
			readSourceSnapshot().then(storedSourceFiles),
		)
		manifest = parseSupplierInventoryManifest(source.value?.manifestContent)
	}
	if (!manifest) return { outcome, supplierMismatch: null }
	const kody = isRecord(manifest.kody) ? manifest.kody : null
	const slots = isRecord(kody?.credentials) ? kody.credentials : {}
	return {
		outcome,
		supplierMismatch: hasCredentialSupplierMismatch(
			raw,
			explicitCredentialSuppliers(slots),
		),
	}
}

async function backfillPage(
	env: Env,
	{ cursor, limit, dryRun }: { cursor: number; limit: number; dryRun: boolean },
) {
	const { results } = await env.APP_DB.prepare(
		`SELECT s.id AS source_id, s.user_id, s.published_commit, s.serving_commit
			FROM saved_packages p
			JOIN entity_sources s ON s.id = p.source_id
				AND s.user_id = p.user_id AND s.entity_kind = 'package'
			WHERE s.published_commit IS NOT NULL${andLiveDeletedAtSql('p')}${andLiveDeletedAtSql('s')}
			ORDER BY p.id LIMIT ? OFFSET ?`,
	)
		.bind(limit + 1, cursor)
		.all<{
			source_id: string
			user_id: string
			published_commit: string
			serving_commit: string | null
		}>()
	const counts = {
		scanned: 0,
		wouldUpdate: 0,
		updated: 0,
		skipped: 0,
		kvReconciled: 0,
		kvReconcileNeeded: 0,
		errors: 0,
		supplierVersionsWithIncompleteClosure: 0,
		supplierMismatchUnchecked: 0,
		errorReasons: emptyErrorCounts(),
		supplierMismatchErrorReasons: emptyErrorCounts(),
	}
	for (const row of results.slice(0, limit)) {
		for (const publishedCommit of new Set([
			row.published_commit,
			servingCommitForSource(row) ?? row.published_commit,
		])) {
			counts.scanned++
			const inspected = await attempt(() =>
				inspectVersion(
					{
						env,
						userId: row.user_id,
						sourceId: row.source_id,
						publishedCommit,
					},
					dryRun,
				),
			)
			const { outcome, supplierMismatch } = inspected.value ?? {
				outcome: 'unexpectedError' as const,
				supplierMismatch: undefined,
			}
			if (supplierMismatch === true)
				counts.supplierVersionsWithIncompleteClosure++
			if (supplierMismatch === null) counts.supplierMismatchUnchecked++
			if (
				outcome === 'skipped' ||
				outcome === 'updated' ||
				outcome === 'wouldUpdate' ||
				outcome === 'kvReconciled' ||
				outcome === 'kvReconcileNeeded'
			) {
				counts[outcome]++
			} else {
				counts.errors++
				counts.errorReasons[outcome]++
				if (supplierMismatch) counts.supplierMismatchErrorReasons[outcome]++
			}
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
			'Repairs missing supplier fields in existing serving and latest credential closures using stored manifests, and refreshes D1 revisions for matching closures without a complete row. Dry run by default. Start apply with no cursor, page to complete, then verify with a fresh dry run. A pendingRevision error means the pending payload must be finished before retrying this repair; for a pending legacy payload, finish adminCredentialNeedsBackfill first. Returns aggregate counts, including inventory-style supplier mismatches and error reasons.',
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
				kvReconciled: count,
				kvReconcileNeeded: count,
				errors: count,
				supplierVersionsWithIncompleteClosure: count,
				supplierMismatchUnchecked: count,
				errorReasons: z.record(errorReason, count),
				supplierMismatchErrorReasons: z.record(errorReason, count),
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
					resultOf: ({ counts }) =>
						counts.errors || counts.kvReconcileNeeded ? 'failure' : 'success',
					successReason: ({ counts }) =>
						`scanned=${counts.scanned};updated=${counts.updated};skipped=${counts.skipped};kv_reconciled=${counts.kvReconciled};kv_reconcile_needed=${counts.kvReconcileNeeded};errors=${counts.errors}`,
				},
			)
		},
	})
