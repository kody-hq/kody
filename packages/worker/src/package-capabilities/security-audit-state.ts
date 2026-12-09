import { redactErrorAgentPromptText } from '#universal/error-agent-prompt.ts'
import type { AccountPackageSecurityAudit } from '#universal/loader-data.ts'
import { buildPackageSecurityAuditPrompt } from '#universal/package-security-audit-prompt.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	gradePackageSecurityAuditCriteria,
	packageSecurityAuditAgentLabel,
	type OwnerPackageSecurityAuditView,
	type PackageSecurityAuditDetailView,
	type PackageSecurityAuditView,
} from '#universal/package-security-audit-rubric.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { getServedPackageCapabilityApproval } from './capability-approvals-repo.ts'
import {
	getLatestPackageSecurityAudit,
	getPreviousAuditedCommit,
	type PackageSecurityAuditRecord,
} from './security-audits-repo.ts'

async function lookupRecorderUsername(db: D1Database, personId: string) {
	const row = await db
		.prepare(
			`SELECT username FROM users WHERE stable_user_id = ?${andLiveDeletedAtSql()} LIMIT 1`,
		)
		.bind(personId)
		.first<{ username: string | null }>()
	const username = row?.username?.trim()
	return username ? `@${username}` : null
}

/**
 * Re-redact free text on read, so rows stored before a redactor improvement
 * never show a credential the current redactor would catch.
 */
function redactStoredAudit(
	audit: PackageSecurityAuditRecord,
): PackageSecurityAuditRecord {
	const redactOptional = (value: string | undefined) =>
		value === undefined ? undefined : redactErrorAgentPromptText(value)
	return {
		...audit,
		summary: redactErrorAgentPromptText(audit.summary),
		auditorLabel:
			audit.auditorLabel === null
				? null
				: redactErrorAgentPromptText(audit.auditorLabel),
		grades:
			audit.grades?.map((grade) => {
				const evidence = redactOptional(grade.evidence)
				const fix = redactOptional(grade.fix)
				const note = redactOptional(grade.note)
				return {
					id: grade.id,
					grade: grade.grade,
					...(evidence === undefined ? {} : { evidence }),
					...(fix === undefined ? {} : { fix }),
					...(note === undefined ? {} : { note }),
				}
			}) ?? null,
		packageVersion: redactErrorAgentPromptText(audit.packageVersion),
		model: redactErrorAgentPromptText(audit.model),
		harnessName: redactErrorAgentPromptText(audit.harnessName),
		harnessVersion: redactErrorAgentPromptText(audit.harnessVersion),
		startedAt: redactErrorAgentPromptText(audit.startedAt),
	}
}

/** Grades and every metadata field, no summary or recorder. */
function toPackageSecurityAuditDetailView(
	audit: PackageSecurityAuditRecord,
): PackageSecurityAuditDetailView {
	return {
		verdict: audit.verdict,
		publishedCommit: audit.publishedCommit,
		rubricVersion: audit.rubricVersion,
		criteria: audit.grades
			? gradePackageSecurityAuditCriteria(audit.grades)
			: null,
		metadata: {
			publishedCommit: audit.publishedCommit,
			packageVersion: audit.packageVersion,
			model: audit.model,
			harnessName: audit.harnessName,
			harnessVersion: audit.harnessVersion,
			sourceCoverage: audit.sourceCoverage,
			reviewerActor: audit.reviewerActor,
			requestSource: audit.requestSource,
			startedAt: audit.startedAt,
			recordedAt: audit.recordedAt,
		},
	}
}

/**
 * The latest audit matching the supplied published commit and capability
 * fingerprint, or null if that pair has no audit.
 */
export async function loadCurrentPackageSecurityAudit(
	db: D1Database,
	input: {
		ownerUserId: string
		packageId: string
		publishedCommit: string
		fingerprint: string
	},
): Promise<OwnerPackageSecurityAuditView | null> {
	const stored = await getLatestPackageSecurityAudit(db, input)
	if (!stored) return null
	const audit = redactStoredAudit(stored)
	const recorder =
		(await lookupRecorderUsername(db, audit.recordedByUserId)) ??
		'a former member'
	const auditor =
		packageSecurityAuditAgentLabel(audit) ?? audit.auditorLabel ?? recorder
	return {
		...toPackageSecurityAuditDetailView(audit),
		summary: audit.summary,
		auditor,
		recordedBy: auditor === recorder ? null : recorder,
		recordedAt: audit.recordedAt,
	}
}

/**
 * Public view: verdict, rubric version, and grades with commit, model,
 * harness, source coverage, and recorded date.
 */
function toPublicPackageSecurityAuditView(
	audit: PackageSecurityAuditRecord,
): PackageSecurityAuditView {
	return {
		verdict: audit.verdict,
		publishedCommit: audit.publishedCommit,
		rubricVersion: audit.rubricVersion,
		criteria: audit.grades
			? gradePackageSecurityAuditCriteria(audit.grades)
			: null,
		metadata: {
			publishedCommit: audit.publishedCommit,
			model: audit.model,
			harnessName: audit.harnessName,
			harnessVersion: audit.harnessVersion,
			sourceCoverage: audit.sourceCoverage,
			recordedAt: audit.recordedAt,
		},
	}
}

/**
 * The audit an internet-visible package shows publicly: the audit of the
 * exact commit and capability fingerprint its app serves to visitors. Null
 * for any package that is not internet-visible, so a private package never
 * shows one, and null when the served version was never audited.
 */
export async function loadPublicPackageSecurityAudit(
	db: D1Database,
	savedPackage: Pick<
		SavedPackageRecord,
		'id' | 'userId' | 'sourceId' | 'isInternetVisible'
	>,
): Promise<PackageSecurityAuditView | null> {
	if (!savedPackage.isInternetVisible) return null
	const served = await getServedPackageCapabilityApproval(db, {
		packageId: savedPackage.id,
		ownerUserId: savedPackage.userId,
		sourceId: savedPackage.sourceId,
	})
	if (!served) return null
	const audit = await getLatestPackageSecurityAudit(db, {
		packageId: savedPackage.id,
		ownerUserId: savedPackage.userId,
		publishedCommit: served.publishedCommit,
		fingerprint: served.fingerprint,
	})
	return audit
		? toPublicPackageSecurityAuditView(redactStoredAudit(audit))
		: null
}

/** Approval-page state, with a prompt if unaudited or recorded without grades. */
export async function loadPackageSecurityAuditState(input: {
	db: D1Database
	ownerUserId: string
	packageId: string
	packageName: string
	publishedCommit: string | null
	fingerprint: string
	approvalUrl: string
}): Promise<AccountPackageSecurityAudit> {
	const publishedCommit = input.publishedCommit
	if (!publishedCommit) return { status: 'unpublished' }
	const audit = await loadCurrentPackageSecurityAudit(input.db, {
		ownerUserId: input.ownerUserId,
		packageId: input.packageId,
		publishedCommit,
		fingerprint: input.fingerprint,
	})
	const prompt = async () =>
		buildPackageSecurityAuditPrompt({
			packageName: input.packageName,
			packageId: input.packageId,
			publishedCommit,
			fingerprint: input.fingerprint,
			approvalUrl: input.approvalUrl,
			previousAuditedCommit: await getPreviousAuditedCommit(input.db, {
				packageId: input.packageId,
				ownerUserId: input.ownerUserId,
				publishedCommit,
			}),
		})
	if (audit) {
		return {
			status: 'audited',
			...audit,
			// Permanent: audits from before the rubric are kept, never regraded.
			reauditPrompt: audit.criteria ? null : await prompt(),
		}
	}
	return { status: 'not_audited', prompt: await prompt() }
}
