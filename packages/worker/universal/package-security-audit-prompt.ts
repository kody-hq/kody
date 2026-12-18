import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import { parseListingOwnerUsername } from '#universal/community-links.ts'
import {
	packageSecurityAuditCriteria,
	packageSecurityAuditRubricVersion,
} from './package-security-audit-rubric.ts'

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
	const previous = input.previousAuditedCommit
	return orgScopedAgentPrompt(
		[
			`Please run a security audit of my Kody package ${input.packageName} before I approve its capabilities.`,
			'',
			'Audit exactly this published version:',
			`- package_id: ${input.packageId}`,
			`- published_commit: ${input.publishedCommit}`,
			`- capability fingerprint: ${input.fingerprint}`,
			previous
				? `- previously audited commit: ${previous} (review the diff from it for prior-diff, then still review the whole published version)`
				: '- previously audited commit: none (grade prior-diff not_applicable)',
			`- approval page: ${input.approvalUrl}`,
			'',
			'Get the source at that commit (Kody `packageGetGitRemote` gives a clone URL). Grade every criterion below as `pass`, `fail`, `not_applicable`, or `not_checked`. A `fail` needs `evidence` (file:line) and one concrete `fix` step. Grade `not_checked` when you could not review it. Do not guess a pass.',
			'',
			'Kody computes the verdict from your grades: any critical fail is "do not approve"; any high fail, or a critical or high criterion left `not_checked`, is "fix first"; otherwise it is "pass". Medium fails stay visible without blocking a pass.',
			'',
			`Criteria (rubric ${packageSecurityAuditRubricVersion}):`,
			...packageSecurityAuditCriteria.map(
				(criterion) =>
					`- ${criterion.id} (${criterion.severity}): ${criterion.check}`,
			),
			'',
			`Then record the result with the Kody operation \`${packageSecurityAuditRecordOperation}\` (Kody MCP \`api\` or \`execute\`, \`kody execute\`, or Open API \`${packageSecurityAuditRecordHttpRoute(input.packageId)}\`) using:`,
			`- package_id: "${input.packageId}", published_commit: "${input.publishedCommit}", fingerprint: "${input.fingerprint}"`,
			'- summary: a short plain-language summary for me of what you checked and found (never include credential values)',
			'- criteria: one `{ id, grade, evidence?, fix?, note? }` for every criterion id above',
			'- metadata (optional): `model`, `harness_name`, `harness_version`, `started_at` (ISO time you started), and `source_coverage` (`full_source`, `partial`, `minified`, or `unknown`). Use "unknown" for anything you cannot say. Do not guess.',
			'',
			'For example, in Kody execute:',
			`kody.${packageSecurityAuditRecordOperation}({ package_id: "${input.packageId}", published_commit: "${input.publishedCommit}", fingerprint: "${input.fingerprint}", summary: "…", criteria: [{ id: "credentials", grade: "pass" }, …], metadata: { model: "unknown", source_coverage: "full_source" } })`,
			'',
			`When it is recorded, send me the approval page link (${input.approvalUrl}). Recording the audit does not approve anything. Do not approve capabilities or change package settings; I will approve on the website myself.`,
		].join('\n'),
		parseListingOwnerUsername(input.packageName),
	)
}
