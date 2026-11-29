import type { AccountPackageSecurityAudit } from '#universal/loader-data.ts'
import { buildPackageSecurityAuditPrompt } from '#universal/package-security-audit-prompt.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	gradePackageSecurityAuditCriteria,
	packageSecurityAuditAgentLabel,
	type OwnerPackageSecurityAuditView,
	type PackageSecurityAuditView,
} from '#universal/package-security-audit-rubric.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import {
	getLatestPackageSecurityAudit,
	getLatestPackageSecurityAuditForCommit,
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

/** Public-safe view: grades and metadata, no summary or recorder. */
export function toPackageSecurityAuditView(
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
 * The audit recorded for exactly this published commit + capability
 * fingerprint. Any newer publish or capability change has no matching row,
 * so it reads as not audited.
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
	const audit = await getLatestPackageSecurityAudit(db, input)
	if (!audit) return null
	const recorder =
		(await lookupRecorderUsername(db, audit.recordedByUserId)) ??
		'a former member'
	const auditor =
		packageSecurityAuditAgentLabel(audit) ?? audit.auditorLabel ?? recorder
	return {
		...toPackageSecurityAuditView(audit),
		summary: audit.summary,
		auditor,
		recordedBy: auditor === recorder ? null : recorder,
		recordedAt: audit.recordedAt,
	}
}

/**
 * The audit an internet-visible package shows publicly: the latest audit of
 * its current published commit. Null for any package that is not
 * internet-visible, so a private or unpublished-to-the-internet package
 * never shows one.
 */
export async function loadPublicPackageSecurityAudit(
	db: D1Database,
	savedPackage: Pick<
		SavedPackageRecord,
		'id' | 'userId' | 'sourceId' | 'isInternetVisible'
	>,
): Promise<PackageSecurityAuditView | null> {
	if (!savedPackage.isInternetVisible) return null
	const source = await getEntitySourceById(db, savedPackage.sourceId)
	if (!source?.published_commit || source.user_id !== savedPackage.userId) {
		return null
	}
	const audit = await getLatestPackageSecurityAuditForCommit(db, {
		packageId: savedPackage.id,
		ownerUserId: savedPackage.userId,
		publishedCommit: source.published_commit,
	})
	return audit ? toPackageSecurityAuditView(audit) : null
}

/** Approval-page audit state, with the agent prompt when not yet audited. */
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
			reauditPrompt: audit.criteria ? null : await prompt(),
		}
	}
	return { status: 'not_audited', prompt: await prompt() }
}
