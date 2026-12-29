import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import { parseListingOwnerUsername } from '#universal/community-links.ts'

export const packageSecurityAuditAnchor = 'security-audit'
export const packageSecurityAuditSummaryMaxLength = 4000
export const packageSecurityAuditEvidenceMaxLength = 500
export const packageSecurityAuditFixMaxLength = 500
export const packageSecurityAuditNoteMaxLength = 500
export const packageSecurityAuditMetadataMaxLength = 120
export const packageSecurityAuditRecordOperation = 'packageSecurityAuditRecord'

export function packageSecurityAuditRecordHttpRoute(packageId: string) {
	return `POST /v1/packages/${encodeURIComponent(packageId)}/security-audits`
}

export type PackageSecurityAuditPromptInput = {
	packageName: string
	packageId: string
	publishedCommit: string
	fingerprint: string
	approvalUrl: string
	/** Commit of the most recent earlier audit, for the `prior-diff` check. */
	previousAuditedCommit?: string | null
}

/**
 * Copyable prompt the owner hands to their agent. Raw ids live here (and in
 * the page Details disclosure) so the visible page stays plain-language.
 */
export function buildPackageSecurityAuditPrompt(
	input: PackageSecurityAuditPromptInput,
): string {
	return orgScopedAgentPrompt(
		`Audit the published version of my Kody package ${input.packageName} using https://kody.codes/docs/agent-wiki-package-audit.md before I approve its capabilities. Use package_id: ${input.packageId}, published_commit: ${input.publishedCommit}, capability fingerprint: ${input.fingerprint}, and previously audited commit: ${input.previousAuditedCommit ?? 'none'}. Approval page: ${input.approvalUrl}`,
		parseListingOwnerUsername(input.packageName),
	)
}
