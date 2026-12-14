import { roleHasFullAccess } from '#worker/orgs/admin-role-rules.ts'
import type { OrgTransferOrphan } from '#worker/org-transfer/plan.ts'
import type { OrgTransferRow } from '#worker/org-transfer/snapshot.ts'

export type TransferStagingFailure =
	| 'no_published_source'
	| 'published_source_read_failed'
	| 'renamed_source_invalid'
	| 'renamed_build_failed'
	| 'pinned_dependency_stays_in_source'
	| 'staged_git_ref_unavailable'
	| 'target_review_unavailable'
	| 'staged_credential_needs_unavailable'
	| 'transfer_dependency_cycle'

type TransferCapabilityReview =
	| { fingerprint: string }
	| { failure: TransferStagingFailure }

export type TransferApprovalDisposition = {
	kind:
		| 'capability_approval'
		| 'internet_visibility'
		| 'approval_request'
		| 'security_audit'
		| 'app_cookie_warning'
		| 'merge_request'
	id: string
	action: 'carry' | 'reset'
	reason:
		| 'fingerprint_matches'
		| 'capabilities_changed'
		| 'no_matching_approval'
		| 'applier_cannot_approve'
		| 'release_cannot_be_staged'
		| 'source_org_review'
	staging_failure?: TransferStagingFailure
}

const resetOnlyReviewKinds = {
	package_approval_requests: 'approval_request',
	package_security_audits: 'security_audit',
	package_app_cookie_warnings: 'app_cookie_warning',
	package_merge_requests: 'merge_request',
} as const

export function planTransferredPackageApprovals(input: {
	packageId: string
	internetVisible: boolean
	servingApprovalId: string | undefined
	targetRole: string | undefined
	review: TransferCapabilityReview
	orphans: ReadonlyArray<OrgTransferOrphan>
}): {
	dispositions: Array<TransferApprovalDisposition>
	carried: Array<OrgTransferRow>
	keepInternetVisible: boolean
} {
	const dispositions: Array<TransferApprovalDisposition> = []
	const carried: Array<OrgTransferRow> = []
	const stagingFailure =
		'failure' in input.review ? input.review.failure : undefined
	const stagedFingerprint =
		'fingerprint' in input.review ? input.review.fingerprint : undefined
	const stagingDetails = stagingFailure
		? { staging_failure: stagingFailure }
		: {}
	const transferResetReason = stagingFailure
		? 'release_cannot_be_staged'
		: !roleHasFullAccess(input.targetRole)
			? 'applier_cannot_approve'
			: null
	let hadServingApproval = false
	for (const orphan of input.orphans) {
		if (orphan.row['package_id'] !== input.packageId) continue
		if (orphan.table === 'package_capability_approvals') {
			if (orphan.key === input.servingApprovalId) hadServingApproval = true
			const reason =
				transferResetReason ??
				(stagedFingerprint !== undefined &&
				orphan.row['fingerprint'] === stagedFingerprint
					? 'fingerprint_matches'
					: 'capabilities_changed')
			const carry = reason === 'fingerprint_matches'
			if (carry) carried.push(orphan.row)
			dispositions.push({
				kind: 'capability_approval',
				id: orphan.key,
				action: carry ? 'carry' : 'reset',
				reason,
				...stagingDetails,
			})
			continue
		}
		if (!Object.hasOwn(resetOnlyReviewKinds, orphan.table)) continue
		dispositions.push({
			kind: resetOnlyReviewKinds[
				orphan.table as keyof typeof resetOnlyReviewKinds
			],
			id: orphan.key,
			action: 'reset',
			reason: stagingFailure ? 'release_cannot_be_staged' : 'source_org_review',
			...stagingDetails,
		})
	}
	const keepInternetVisible =
		input.internetVisible &&
		carried.some((row) => row['id'] === input.servingApprovalId)
	if (input.internetVisible) {
		dispositions.push({
			kind: 'internet_visibility',
			id: input.packageId,
			action: keepInternetVisible ? 'carry' : 'reset',
			reason: keepInternetVisible
				? 'fingerprint_matches'
				: (transferResetReason ??
					(hadServingApproval
						? 'capabilities_changed'
						: 'no_matching_approval')),
			...stagingDetails,
		})
	}
	return { dispositions, carried, keepInternetVisible }
}
