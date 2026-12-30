import { waitUntil } from 'cloudflare:workers'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { auditDatabaseFromEnv } from '#worker/audit-log.ts'
import { logAutomaticOrgAuditEvent } from '#worker/log-lake/org-audit.ts'
import { orgAuditEventResults } from '#worker/orgs/org-audit.ts'
import type { SecretScope } from '#worker/secrets/types.ts'
import type { CredentialFillSite } from './fill-placement.ts'
import type { PackageStamp } from './package-stamp.ts'
import { reportOrgAuditWriteFailure } from './report-org-audit-write-failure.ts'

const legacyFillAuditAction = 'credential.legacy_fill'
export const legacyFillResults = [...orgAuditEventResults, 'skipped'] as const
export const legacyFillPlacements = [
	'header',
	'query',
	'path',
	'body',
	'url-authority',
	'webhook-signing',
] as const
export const legacyFillModes = [
	'need',
	'name',
	'provider',
	'integration',
	'unknown',
] as const
export const legacyFillSurfaces = [
	'execute',
	'package',
	'package-app',
	'local',
	'email',
	'webhook',
	'schedule',
	'event',
] as const
type LegacyFillPlacement = (typeof legacyFillPlacements)[number]
export type LegacyFillMode = (typeof legacyFillModes)[number]

export function legacyFillCommitSha(input: {
	packageStamp: PackageStamp | null
	appRevision?: { packageId: string; publishedCommit: string | null } | null
	executedPackages?: Readonly<
		Record<string, { packageId: string; publishedCommit: string }>
	>
}) {
	const stamp = input.packageStamp
	if (!stamp || stamp.kind === 'claimed') return null
	const revisions = new Set<string>()
	if (
		input.appRevision?.packageId === stamp.packageId &&
		input.appRevision.publishedCommit
	) {
		revisions.add(input.appRevision.publishedCommit)
	}
	for (const pkg of Object.values(input.executedPackages ?? {})) {
		if (pkg.packageId === stamp.packageId) revisions.add(pkg.publishedCommit)
	}
	const [sha] = revisions
	return revisions.size === 1 && sha && /^[a-f0-9]{40}$/i.test(sha) ? sha : null
}

export function recordLegacyFill(input: {
	env: Env
	orgId: string | null
	request: RequestContext | null
	packageStamp: PackageStamp | null
	packageApp: boolean
	sites: ReadonlyArray<
		Pick<CredentialFillSite, 'part'> | { part: 'url-authority' }
	>
	mode: LegacyFillMode
	scope?: SecretScope | 'none'
	surface?: (typeof legacyFillSurfaces)[number]
	commitSha?: string | null
	workflowStep?: boolean
	result: (typeof legacyFillResults)[number]
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	const { orgId } = input
	if (!orgId || input.sites.length === 0) return
	const db = auditDatabaseFromEnv(input.env)
	if (db === undefined) return
	const counts: Partial<Record<LegacyFillPlacement, number>> = {}
	for (const { part } of input.sites) counts[part] = (counts[part] ?? 0) + 1
	const surface =
		input.surface ??
		(input.packageApp
			? 'package-app'
			: input.request?.attribution.kind === 'automation'
				? input.request.attribution.source
				: input.packageStamp?.kind === 'claimed' ||
					  input.request?.credential.kind === 'cli'
					? 'local'
					: input.packageStamp
						? 'package'
						: 'execute')
	const skipped = input.result === 'skipped'
	const event = {
		orgId,
		action: legacyFillAuditAction,
		result: input.result === 'skipped' ? ('denied' as const) : input.result,
	}
	const work = logAutomaticOrgAuditEvent(input.env, {
		...event,
		db,
		resourceId: input.packageStamp?.packageId ?? null,
		details: {
			surface,
			mode: input.mode,
			...(input.scope !== undefined && { scope: input.scope }),
			counts,
			commitSha: input.commitSha ?? null,
			runKind: input.workflowStep
				? 'workflow-step'
				: input.request?.credential.kind === 'execution-context-run'
					? 'execution-context-run'
					: surface,
			...(skipped && { outcome: 'skipped' }),
		},
	}).catch((error: unknown) => {
		reportOrgAuditWriteFailure(
			'Failed to record legacy credential placement:',
			event,
			error,
		)
	})
	;(input.waitUntil ?? waitUntil)(work)
}

/** Only fixed labels and attribution. Never record a header, host or token. */
export function recordMintedToken(input: {
	env: Env
	orgId: string | null | undefined
	packageId?: string | null
	helper:
		| 'secretJwtSign'
		| 'credential.sign'
		| 'oauthClientCredentials'
		| 'endpoint'
		| 'gateway'
	format:
		| 'legacy'
		| 'structured'
		| 'client'
		| 'signature'
		| 'sealed-wrapper'
		| 'integration-wrapper'
		| 'dual'
	waitUntil?: (work: Promise<unknown>) => void
}) {
	const { orgId, helper, format } = input
	if (!orgId) return
	const db = auditDatabaseFromEnv(input.env)
	if (!db) return
	const event = {
		orgId,
		action:
			helper === 'gateway'
				? 'credential.token_wrapper'
				: 'credential.token_response',
		result: 'success' as const,
	}
	const work = logAutomaticOrgAuditEvent(input.env, {
		...event,
		db,
		resourceId: input.packageId ?? null,
		details: { helper, format },
	}).catch((error: unknown) => {
		reportOrgAuditWriteFailure('Failed to record token usage:', event, error)
	})
	;(input.waitUntil ?? waitUntil)(work)
}
