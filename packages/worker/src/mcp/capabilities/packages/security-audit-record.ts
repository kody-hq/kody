import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { auditDatabaseFromEnv, logAuditEvent } from '#worker/audit-log.ts'
import {
	authorize,
	authorizePackageWrite,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { buildPackageCapabilityApprovalUrl } from '#worker/package-capabilities/capability-approval-url.ts'
import { loadCapabilityApprovalSummary } from '#worker/package-capabilities/capability-approval-service.ts'
import {
	attemptSelfPublish,
	type SelfPublishAttempt,
} from '#worker/package-capabilities/self-publish.ts'
import {
	selfPublishBlockerReasonSchema,
	selfPublishBlockerSchema,
} from '#worker/package-capabilities/self-publish-blocker-schema.ts'
import { getPendingWentPublicApproval } from '#worker/package-capabilities/went-public-approval.ts'
import { insertPackageSecurityAudit } from '#worker/package-capabilities/security-audits-repo.ts'
import { getCommunityListingByOwnerAndPackage } from '#worker/community/repo.ts'
import { resolvePackageOwnerContext } from '#worker/package-registry/package-owner.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { redactErrorAgentPromptText } from '#universal/error-agent-prompt.ts'
import {
	packageSecurityAuditAnchor,
	packageSecurityAuditEvidenceMaxLength,
	packageSecurityAuditFixMaxLength,
	packageSecurityAuditMetadataMaxLength,
	packageSecurityAuditNoteMaxLength,
	packageSecurityAuditSummaryMaxLength,
} from '#universal/package-security-audit-prompt.ts'
import {
	computePackageSecurityAuditVerdict,
	gradePackageSecurityAuditCriteria,
	packageSecurityAuditCriteria,
	packageSecurityAuditCriterionIds,
	packageSecurityAuditGrades,
	packageSecurityAuditRequestSources,
	packageSecurityAuditReviewerActors,
	packageSecurityAuditRubricVersion,
	packageSecurityAuditSeverities,
	packageSecurityAuditSourceCoverages,
	packageSecurityAuditUnknown,
	packageSecurityAuditVerdicts,
	type PackageSecurityAuditGrade,
	type PackageSecurityAuditRequestSource,
	type PackageSecurityAuditReviewerActor,
} from '#universal/package-security-audit-rubric.ts'
import type { RequestCredentialKind } from '@kody-internal/shared/request-context.ts'

const criterionIdSchema = z.enum(
	packageSecurityAuditCriterionIds as [string, ...Array<string>],
)

const criterionGradeSchema = z
	.object({
		id: criterionIdSchema.describe('Rubric criterion id.'),
		grade: z
			.enum(packageSecurityAuditGrades)
			.describe(
				'`pass`, `fail`, `not_applicable`, or `not_checked` (could not review it; never guess a pass).',
			),
		evidence: z
			.string()
			.trim()
			.max(packageSecurityAuditEvidenceMaxLength)
			.optional()
			.describe(
				'Where: `file:line` or a short equivalent. Required for `fail`.',
			),
		fix: z
			.string()
			.trim()
			.max(packageSecurityAuditFixMaxLength)
			.optional()
			.describe('One concrete fix step. Required for `fail`.'),
		note: z
			.string()
			.trim()
			.max(packageSecurityAuditNoteMaxLength)
			.optional()
			.describe('Optional short note.'),
	})
	.superRefine((value, ctx) => {
		if (value.grade !== 'fail') return
		for (const field of ['evidence', 'fix'] as const) {
			if (!value[field]) {
				ctx.addIssue({
					code: 'custom',
					path: [field],
					message: `A failed criterion (${value.id}) needs ${field}.`,
				})
			}
		}
	})

const metadataText = (description: string) =>
	z
		.string()
		.trim()
		.max(packageSecurityAuditMetadataMaxLength)
		.optional()
		.describe(`${description} Omit or send "unknown" when you cannot say.`)

const metadataInputSchema = z
	.object({
		model: metadataText('Model that performed the review.'),
		harness_name: metadataText('Agent harness (for example a CLI or IDE).'),
		harness_version: metadataText('Harness version.'),
		started_at: z
			.string()
			.trim()
			.max(packageSecurityAuditMetadataMaxLength)
			.refine(
				(value) =>
					value === packageSecurityAuditUnknown ||
					!Number.isNaN(Date.parse(value)),
				'started_at must be an ISO time or "unknown".',
			)
			.optional()
			.describe(
				'ISO time the review started (the server records the end time). Omit or send "unknown" when you cannot say.',
			),
		source_coverage: z
			.enum(packageSecurityAuditSourceCoverages)
			.optional()
			.describe(
				'How much source was reviewed: `full_source`, `partial`, `minified`, or `unknown` (default).',
			),
	})
	.describe('Optional self-reported audit metadata. Never guess.')

const gradedCriterionOutputSchema = z.object({
	id: z.string(),
	title: z.string(),
	severity: z.enum(packageSecurityAuditSeverities),
	grade: z.enum(packageSecurityAuditGrades),
	evidence: z.string().nullable(),
	fix: z.string().nullable(),
	note: z.string().nullable(),
})

const metadataOutputSchema = z.object({
	rubric_version: z.string(),
	published_commit: z.string(),
	fingerprint: z.string(),
	package_version: z.string(),
	model: z.string(),
	harness_name: z.string(),
	harness_version: z.string(),
	source_coverage: z.enum(packageSecurityAuditSourceCoverages),
	reviewer_actor: z.enum(packageSecurityAuditReviewerActors),
	request_source: z.enum(packageSecurityAuditRequestSources),
	started_at: z.string(),
	recorded_at: z.string(),
})

/**
 * Who reviewed, only when the credential says so: an MCP OAuth client is an
 * agent and a browser session is a person. Tokens and the CLI can be either.
 */
function reviewerFromCredential(kind: RequestCredentialKind | undefined): {
	reviewerActor: PackageSecurityAuditReviewerActor
	requestSource: PackageSecurityAuditRequestSource
} {
	switch (kind) {
		case 'mcp-oauth':
			return { reviewerActor: 'agent', requestSource: 'mcp' }
		case 'session':
			return { reviewerActor: 'user', requestSource: 'web' }
		case 'api-token':
		case 'cli':
			return { reviewerActor: 'unknown', requestSource: 'api' }
		default:
			return { reviewerActor: 'unknown', requestSource: 'unknown' }
	}
}

function redactedOrUnknown(value: string | undefined) {
	const trimmed = value?.trim()
	return trimmed
		? redactErrorAgentPromptText(trimmed)
		: packageSecurityAuditUnknown
}

function redactedOrUndefined(value: string | undefined) {
	const trimmed = value?.trim()
	return trimmed ? redactErrorAgentPromptText(trimmed) : undefined
}

export const packageSecurityAuditRecordInputSchema = z.object({
	package_id: z.string().min(1).describe('Saved package id that was audited.'),
	published_commit: z
		.string()
		.trim()
		.min(1)
		.describe(
			'Published commit SHA that was reviewed. Must match the package current published commit.',
		),
	fingerprint: z
		.string()
		.trim()
		.min(1)
		.describe(
			'Capability-set fingerprint that was reviewed. Must match the package current capability fingerprint.',
		),
	summary: z
		.string()
		.trim()
		.min(1)
		.max(packageSecurityAuditSummaryMaxLength)
		.describe(
			'Plain-language summary for the package owner: what was checked, what was found, and anything they should look at before approving. No secret values.',
		),
	criteria: z
		.array(criterionGradeSchema)
		.superRefine((criteria, ctx) => {
			const seen = new Set<string>()
			for (const criterion of criteria) {
				if (seen.has(criterion.id)) {
					ctx.addIssue({
						code: 'custom',
						message: `Criterion ${criterion.id} is graded more than once.`,
					})
				}
				seen.add(criterion.id)
			}
			const missing = packageSecurityAuditCriterionIds.filter(
				(id) => !seen.has(id),
			)
			if (missing.length) {
				ctx.addIssue({
					code: 'custom',
					message: `Grade every rubric criterion. Missing: ${missing.join(', ')}.`,
				})
			}
		})
		.describe(
			`One grade for every rubric criterion id (${packageSecurityAuditRubricVersion}): ${packageSecurityAuditCriterionIds.join(', ')}.`,
		),
	metadata: metadataInputSchema.optional(),
})

export const packageSecurityAuditRecordCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageSecurityAuditRecord',
		contextRuns: 'allow',
		orgPermission: 'package:write',
		description: `Record an informational security audit for the exact published version of a saved package: its published commit plus capability-set fingerprint (both shown in the security audit prompt on the package capability approval page, and in the security_audit next step packageUpdate returns when a package moves toward internet-visible). Review that version against the graded rubric in the audit prompt (${packageSecurityAuditCriteria.length} criteria with fixed severities: ${packageSecurityAuditCriterionIds.join(', ')}), then record a plain-language summary plus a grade for every criterion (pass, fail, not_applicable, or not_checked; a fail needs evidence and one fix step) and optional self-reported metadata (model, harness_name, harness_version, started_at, source_coverage; use unknown when you cannot say). The server computes the verdict from the grades: any critical fail is do_not_approve; any high fail, or a critical or high criterion left not_checked, is fix_first; otherwise pass. It fills the rubric version, package version, reviewer actor, and recorded_at itself. The audit is tied to that commit and fingerprint; a new publish or changed capability set reads as not audited again. Recording an audit approves nothing by itself. One exception: when a request to make the package internet-visible is already pending (packageUpdate internet_visible: true), recording an audit whose computed verdict is pass re-evaluates self-publish, which makes the package internet-visible without the owner click (self_published: true) when the resolved capability set is empty and nothing in its dependency tree declares a credential or another capability. Otherwise hand the owner approval_url next. Requires package:read (to review the source) as well as package:write. Token-shaped strings in the summary, evidence, fixes, notes, and metadata are redacted. When the package is internet-visible, its public package page shows the grades and metadata (not the summary).`,
		keywords: [
			'package',
			'security',
			'audit',
			'review',
			'capabilities',
			'credentials',
			'secrets',
			'approval',
		],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: packageSecurityAuditRecordInputSchema,
		outputSchema: z.object({
			ok: z.literal(true),
			audit_id: z.string(),
			package_id: z.string(),
			published_commit: z.string(),
			fingerprint: z.string(),
			verdict: z
				.enum(packageSecurityAuditVerdicts)
				.describe('Computed by the server from the grades.'),
			rubric_version: z.string(),
			criteria: z
				.array(gradedCriterionOutputSchema)
				.describe('Every rubric criterion in order, with its fixed severity.'),
			metadata: metadataOutputSchema,
			recorded_at: z.string(),
			audit_url: z.string(),
			approval_url: z
				.string()
				.describe('The package approval page to hand the owner next.'),
			next_step: z.string(),
			self_published: z
				.literal(true)
				.optional()
				.describe(
					'Present when this pass made the package internet-visible through self-publish for a pending internet-visible request.',
				),
			self_publish_blocker: selfPublishBlockerSchema
				.optional()
				.describe(
					'Present when an internet-visible request is pending and self-publish still does not apply; the owner approves at approval_url. Same values as packageUpdate self_publish_blocker.',
				),
			self_publish_blocker_reasons: z
				.array(selfPublishBlockerReasonSchema)
				.optional()
				.describe(
					'Structured reasons for self_publish_blocker (same shape as packageUpdate).',
				),
			self_publish_blocker_message: z
				.string()
				.optional()
				.describe(
					'Readable explanation of self_publish_blocker, including approval_url.',
				),
		}),
		async handler(args, ctx) {
			const user = requireMcpUser(ctx.callerContext)
			const owner = await resolvePackageOwnerContext(ctx.env, {
				user,
				request: requireMcpRequest(ctx.callerContext),
			})
			const savedPackage = await getSavedPackageById(ctx.env.APP_DB, {
				userId: owner.ownerUserId,
				packageId: args.package_id,
			})
			if (!savedPackage) {
				throw new McpCallerError('Saved package not found for this user.')
			}
			const authorizeCtx = { env: ctx.env, request: ctx.callerContext.request }
			const resource = {
				id: savedPackage.id,
				userId: savedPackage.userId,
				label: savedPackage.name,
			}
			await authorizePackageWrite(authorizeCtx, resource)
			// An auditor has to be able to read the source it vouches for.
			await authorize(authorizeCtx, 'package:read', packageResource(resource))
			const summary = await loadCapabilityApprovalSummary({
				env: ctx.env,
				ownerUserId: owner.ownerUserId,
				savedPackage,
				requestUrl: ctx.callerContext.baseUrl,
			})
			if (!summary.publishedCommit) {
				throw new McpCallerError(
					`"${savedPackage.name}" has no published version to audit. Publish it first, then audit the published commit.`,
				)
			}
			if (
				args.published_commit !== summary.publishedCommit ||
				args.fingerprint !== summary.capabilitySet.fingerprint
			) {
				throw new McpCallerError(
					`"${savedPackage.name}" changed since this audit started. The current published commit is ${summary.publishedCommit} and the capability fingerprint is ${summary.capabilitySet.fingerprint}. Re-audit the current version and record it with those values.`,
				)
			}

			const sourceCoverage = args.metadata?.source_coverage ?? 'unknown'
			const reviewability = args.criteria.find(
				(criterion) => criterion.id === 'reviewability',
			)
			if (
				sourceCoverage === 'minified' &&
				(reviewability?.grade === 'pass' ||
					reviewability?.grade === 'not_applicable')
			) {
				throw new McpCallerError(
					`source_coverage is minified, so reviewability cannot be ${reviewability.grade}. Grade reviewability not_checked (or fail with evidence and a fix) and record again.`,
				)
			}
			const grades: Array<PackageSecurityAuditGrade> = args.criteria.map(
				(criterion) => {
					const evidence = redactedOrUndefined(criterion.evidence)
					const fix = redactedOrUndefined(criterion.fix)
					const note = redactedOrUndefined(criterion.note)
					return {
						id: criterion.id,
						grade: criterion.grade,
						...(evidence ? { evidence } : {}),
						...(fix ? { fix } : {}),
						...(note ? { note } : {}),
					}
				},
			)
			const listing = await getCommunityListingByOwnerAndPackage(
				ctx.env.APP_DB,
				{ ownerUserId: owner.ownerUserId, packageId: savedPackage.id },
			)
			const packageVersion =
				listing?.pinnedCommit === summary.publishedCommit && listing.version
					? redactErrorAgentPromptText(listing.version)
					: packageSecurityAuditUnknown
			const reviewer = reviewerFromCredential(
				ctx.callerContext.request?.credential.kind,
			)
			const record = await insertPackageSecurityAudit(ctx.env.APP_DB, {
				id: crypto.randomUUID(),
				packageId: savedPackage.id,
				ownerUserId: owner.ownerUserId,
				publishedCommit: summary.publishedCommit,
				fingerprint: summary.capabilitySet.fingerprint,
				verdict: computePackageSecurityAuditVerdict(grades),
				summary: redactErrorAgentPromptText(args.summary),
				auditorLabel: null,
				rubricVersion: packageSecurityAuditRubricVersion,
				grades,
				packageVersion,
				model: redactedOrUnknown(args.metadata?.model),
				harnessName: redactedOrUnknown(args.metadata?.harness_name),
				harnessVersion: redactedOrUnknown(args.metadata?.harness_version),
				sourceCoverage,
				...reviewer,
				startedAt: redactedOrUnknown(args.metadata?.started_at),
				recordedByUserId: owner.actorUserId,
				recordedAt: new Date().toISOString(),
			})
			await logAuditEvent({
				db: auditDatabaseFromEnv(ctx.env),
				category: 'account',
				action: 'package_security_audit_record',
				result: 'success',
				email: user.email,
				clientId: ctx.callerContext.oauthClientId ?? undefined,
				path: '/mcp',
				reason: [
					`package_id=${savedPackage.id}`,
					`published_commit=${record.publishedCommit}`,
					`fingerprint=${record.fingerprint}`,
					`verdict=${record.verdict}`,
					`audit_id=${record.id}`,
				].join(';'),
			})

			const approvalUrl = buildPackageCapabilityApprovalUrl({
				baseUrl: ctx.callerContext.baseUrl,
				username: owner.ownerScope,
				kodyId: savedPackage.kodyId,
			})
			const selfPublish = await reevaluatePendingSelfPublish({
				env: ctx.env,
				request: requireMcpRequest(ctx.callerContext),
				requestUrl: ctx.callerContext.baseUrl,
				ownerUserId: owner.ownerUserId,
				actorUserId: owner.actorUserId,
				savedPackage,
				summary,
				approvalUrl,
				verdict: record.verdict,
			})
			const blockedMessage =
				selfPublish?.status === 'blocked' ? selfPublish.detail.message : null
			return {
				ok: true as const,
				audit_id: record.id,
				package_id: record.packageId,
				published_commit: record.publishedCommit,
				fingerprint: record.fingerprint,
				verdict: record.verdict,
				rubric_version: packageSecurityAuditRubricVersion,
				criteria: gradePackageSecurityAuditCriteria(grades),
				metadata: {
					rubric_version: packageSecurityAuditRubricVersion,
					published_commit: record.publishedCommit,
					fingerprint: record.fingerprint,
					package_version: record.packageVersion,
					model: record.model,
					harness_name: record.harnessName,
					harness_version: record.harnessVersion,
					source_coverage: record.sourceCoverage,
					reviewer_actor: record.reviewerActor,
					request_source: record.requestSource,
					started_at: record.startedAt,
					recorded_at: record.recordedAt,
				},
				recorded_at: record.recordedAt,
				audit_url: `${approvalUrl}#${packageSecurityAuditAnchor}`,
				approval_url: approvalUrl,
				next_step:
					selfPublish?.status === 'self_published'
						? `Audit recorded for published commit ${record.publishedCommit}, and the pending internet-visible request was self-published: the package is internet-visible now. The owner can review it at ${approvalUrl}.`
						: blockedMessage
							? `Audit recorded for published commit ${record.publishedCommit}. ${blockedMessage}`
							: `Audit recorded for published commit ${record.publishedCommit} with computed verdict ${record.verdict}. Send the owner ${approvalUrl} to read it and decide; recording an audit approves nothing.`,
				...(selfPublish?.status === 'self_published'
					? { self_published: true as const }
					: {}),
				...(selfPublish?.status === 'blocked'
					? {
							self_publish_blocker: selfPublish.blocker,
							self_publish_blocker_reasons: selfPublish.reasons,
							self_publish_blocker_message: selfPublish.detail.message,
						}
					: {}),
			}
		},
	},
)

/**
 * A computed pass recorded while an internet-visible request is pending gets the same
 * self-publish evaluation as toggling it again. A failed attempt leaves the
 * request pending for the owner; the audit stays recorded either way.
 */
async function reevaluatePendingSelfPublish(
	input: Parameters<typeof attemptSelfPublish>[0] & { verdict: string },
): Promise<SelfPublishAttempt | null> {
	if (input.verdict !== 'pass' || input.savedPackage.isInternetVisible) {
		return null
	}
	const pending = await getPendingWentPublicApproval({
		env: input.env,
		ownerUserId: input.ownerUserId,
		packageId: input.savedPackage.id,
	})
	if (!pending) return null
	// A request for an older publish can no longer be approved by anyone, so
	// self-publish enqueues one for the audited commit instead, as a re-toggle
	// would.
	const pendingRequestId =
		pending.baseCommit === input.summary.publishedCommit
			? pending.id
			: undefined
	try {
		return await attemptSelfPublish({ ...input, pendingRequestId })
	} catch (error) {
		// The audit is already recorded; failing here would invite a duplicate on retry.
		console.error('Self-publish re-evaluation after a security audit failed', {
			packageId: input.savedPackage.id,
			error,
		})
		return null
	}
}
