import { expect, test } from 'vitest'
import {
	computePackageSecurityAuditVerdict,
	gradePackageSecurityAuditCriteria,
	packageSecurityAuditCriterionIds,
	type PackageSecurityAuditGrade,
} from './package-security-audit-rubric.ts'

function allGrades(
	overrides: Record<string, PackageSecurityAuditGrade['grade']> = {},
): Array<PackageSecurityAuditGrade> {
	return packageSecurityAuditCriterionIds.map((id) => ({
		id,
		grade: overrides[id] ?? (id === 'prior-diff' ? 'not_applicable' : 'pass'),
	}))
}

test('prioritizes critical failures and unresolved high-risk findings in the audit verdict', () => {
	for (const [grades, expected] of [
		[allGrades(), 'pass'],
		[allGrades({ secrets: 'fail', hosts: 'fail' }), 'do_not_approve'],
		// a high fail or a critical or high not_checked computes fix_first
		[allGrades({ hosts: 'fail' }), 'fix_first'],
		[allGrades({ exposure: 'not_checked' }), 'fix_first'],
		[allGrades({ reviewability: 'not_checked' }), 'fix_first'],
		[
			allGrades({ 'data-handling': 'fail', 'resource-abuse': 'not_checked' }),
			'pass',
		],
	] as const) {
		expect
			.soft(computePackageSecurityAuditVerdict(grades), JSON.stringify(grades))
			.toBe(expected)
	}
})

test('missing criteria read as not_checked', () => {
	const grades = allGrades().filter((grade) => grade.id !== 'credentials')
	expect(computePackageSecurityAuditVerdict(grades)).toBe('fix_first')
	expect(
		gradePackageSecurityAuditCriteria(grades).find(
			(criterion) => criterion.id === 'credentials',
		),
	).toMatchObject({ grade: 'not_checked', severity: 'critical' })
})
