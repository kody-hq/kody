import { expect, test } from 'vitest'
import type { OrgTransferOrphan } from '#worker/org-transfer/plan.ts'
import { planTransferredPackageApprovals } from './approval-disposition.ts'

function orphan(
	table: string,
	id: string,
	fingerprint?: string,
): OrgTransferOrphan {
	return {
		table,
		key: id,
		reason: '',
		cleanup: 'delete',
		row: {
			__rowid: 1,
			id,
			package_id: 'package-1',
			fingerprint: fingerprint ?? null,
		},
	}
}

const input = {
	packageId: 'package-1',
	internetVisible: true,
	servingApprovalId: 'serving-pin',
	targetRole: 'admin',
	review: { fingerprint: 'exact' },
	orphans: [
		orphan('package_capability_approvals', 'serving-pin', 'exact'),
		orphan('package_capability_approvals', 'old-pin', 'different'),
		orphan('package_approval_requests', 'request'),
		orphan('package_security_audits', 'audit'),
		orphan('package_app_cookie_warnings', 'cookie-warning'),
		orphan('package_merge_requests', 'merge-request'),
	],
}

test('reports each carried and reset approval for the staged capability set', () => {
	const result = planTransferredPackageApprovals(input)
	expect(result.carried).toEqual([input.orphans[0]!.row])
	expect(result.keepInternetVisible).toBe(true)
	expect(result.dispositions).toEqual([
		{
			id: 'serving-pin',
			kind: 'capability_approval',
			action: 'carry',
			reason: 'fingerprint_matches',
		},
		{
			id: 'old-pin',
			kind: 'capability_approval',
			action: 'reset',
			reason: 'capabilities_changed',
		},
		{
			id: 'request',
			kind: 'approval_request',
			action: 'reset',
			reason: 'source_org_review',
		},
		{
			id: 'audit',
			kind: 'security_audit',
			action: 'reset',
			reason: 'source_org_review',
		},
		{
			id: 'cookie-warning',
			kind: 'app_cookie_warning',
			action: 'reset',
			reason: 'source_org_review',
		},
		{
			id: 'merge-request',
			kind: 'merge_request',
			action: 'reset',
			reason: 'source_org_review',
		},
		{
			id: 'package-1',
			kind: 'internet_visibility',
			action: 'carry',
			reason: 'fingerprint_matches',
		},
	])
})

test('a matching historical pin does not preserve visibility on its own', () => {
	const result = planTransferredPackageApprovals({
		...input,
		review: { fingerprint: 'different' },
	})
	expect(result.carried).toEqual([input.orphans[1]!.row])
	expect(result.keepInternetVisible).toBe(false)
	expect(result.dispositions.at(-1)).toMatchObject({
		action: 'reset',
		reason: 'capabilities_changed',
	})
})

test('an applier without target approval rights cannot carry any approval', () => {
	const result = planTransferredPackageApprovals({
		...input,
		targetRole: 'member',
	})
	expect(result.carried).toEqual([])
	expect(result.keepInternetVisible).toBe(false)
	expect(result.dispositions[0]).toMatchObject({
		action: 'reset',
		reason: 'applier_cannot_approve',
	})
})

test('an unstageable release reports the staging failure and never carries', () => {
	const result = planTransferredPackageApprovals({
		...input,
		review: { failure: 'renamed_build_failed' },
	})
	expect(result.carried).toEqual([])
	expect(result.keepInternetVisible).toBe(false)
	for (const decision of result.dispositions) {
		expect(decision).toMatchObject({
			action: 'reset',
			staging_failure: 'renamed_build_failed',
		})
	}
})
