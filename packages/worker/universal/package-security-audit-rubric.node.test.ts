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

test('all passing grades compute pass', () => {
	expect(computePackageSecurityAuditVerdict(allGrades())).toBe('pass')
})

test('a critical fail computes do_not_approve even alongside high fails', () => {
	expect(
		computePackageSecurityAuditVerdict(
			allGrades({ secrets: 'fail', hosts: 'fail' }),
		),
	).toBe('do_not_approve')
})

test('a high fail or a critical or high not_checked computes fix_first', () => {
	expect(computePackageSecurityAuditVerdict(allGrades({ hosts: 'fail' }))).toBe(
		'fix_first',
	)
	expect(
		computePackageSecurityAuditVerdict(allGrades({ exposure: 'not_checked' })),
	).toBe('fix_first')
	expect(
		computePackageSecurityAuditVerdict(
			allGrades({ reviewability: 'not_checked' }),
		),
	).toBe('fix_first')
})

test('medium fails and not_checked stay visible without blocking pass', () => {
	expect(
		computePackageSecurityAuditVerdict(
			allGrades({ 'data-handling': 'fail', 'resource-abuse': 'not_checked' }),
		),
	).toBe('pass')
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
