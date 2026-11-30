import {
	computePackageSecurityAuditVerdict,
	packageSecurityAuditCriterionIds,
	packageSecurityAuditRubricVersion,
	type PackageSecurityAuditGrade,
} from '#universal/package-security-audit-rubric.ts'
import type { PackageSecurityAuditRecord } from './security-audits-repo.ts'

type AuditInput = Omit<PackageSecurityAuditRecord, 'createdAt'>

/** Every current criterion graded `pass`, with per-id overrides. */
export function packageSecurityAuditGrades(
	overrides: Partial<
		Record<string, Omit<PackageSecurityAuditGrade, 'id'>>
	> = {},
): Array<PackageSecurityAuditGrade> {
	return packageSecurityAuditCriterionIds.map((id) => ({
		id,
		grade: id === 'prior-diff' ? 'not_applicable' : 'pass',
		...overrides[id],
	}))
}

const unknownMetadata = {
	packageVersion: 'unknown',
	model: 'unknown',
	harnessName: 'unknown',
	harnessVersion: 'unknown',
	sourceCoverage: 'unknown',
	reviewerActor: 'unknown',
	requestSource: 'unknown',
	startedAt: 'unknown',
} as const

/** A row as recorded before the rubric: verdict and summary, no grades. */
export function legacyPackageSecurityAudit(
	input: Pick<
		AuditInput,
		'packageId' | 'ownerUserId' | 'publishedCommit' | 'fingerprint'
	> &
		Partial<AuditInput>,
): AuditInput {
	return {
		id: crypto.randomUUID(),
		verdict: 'pass',
		summary: 'Nothing concerning.',
		auditorLabel: 'Audit Agent',
		rubricVersion: null,
		grades: null,
		recordedByUserId: 'person-1',
		recordedAt: '2026-10-14T15:30:00.000Z',
		...unknownMetadata,
		...input,
	}
}

/** A graded row, with the verdict computed from its grades. */
export function gradedPackageSecurityAudit(
	input: Pick<
		AuditInput,
		'packageId' | 'ownerUserId' | 'publishedCommit' | 'fingerprint'
	> &
		Partial<AuditInput>,
): AuditInput {
	const grades = input.grades ?? packageSecurityAuditGrades()
	return {
		id: crypto.randomUUID(),
		summary: 'Reviewed every file; no blocking findings.',
		auditorLabel: null,
		recordedByUserId: 'person-1',
		recordedAt: '2026-10-14T15:30:00.000Z',
		...unknownMetadata,
		...input,
		rubricVersion: packageSecurityAuditRubricVersion,
		grades,
		verdict: computePackageSecurityAuditVerdict(grades),
	}
}
