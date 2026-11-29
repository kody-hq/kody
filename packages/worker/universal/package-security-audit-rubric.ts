/**
 * The graded security audit rubric. Severity is fixed here, never chosen by
 * the auditing agent, and the overall verdict is computed from the grades.
 */
export const packageSecurityAuditRubricVersion = 'kody-package-audit-2026-11'

export const packageSecurityAuditSeverities = [
	'critical',
	'high',
	'medium',
] as const

export type PackageSecurityAuditSeverity =
	(typeof packageSecurityAuditSeverities)[number]

export const packageSecurityAuditCriteria = [
	{
		id: 'credentials',
		severity: 'critical',
		title: 'Declared credentials',
		check:
			'Declare every credential, secret, and integration the package or its dependencies use. Do not use undeclared ones. Do not declare access the code never needs.',
	},
	{
		id: 'secrets',
		severity: 'critical',
		title: 'Secrets kept out',
		check:
			'Keep credentials and secret values out of source, fixtures, logs, errors, prompts, and responses.',
	},
	{
		id: 'exposure',
		severity: 'critical',
		title: 'Public exposure',
		check:
			'Keep private data and credentials off public app routes, exports, and responses.',
	},
	{
		id: 'capability-expansion',
		severity: 'critical',
		title: 'Capability expansion',
		check:
			"Only call declared capabilities. Do not reach further through dynamic or computed names, eval, runtime imports, or paths widened through dependencies or the publisher's profile.",
	},
	{
		id: 'hosts',
		severity: 'high',
		title: 'Network hosts',
		check:
			'Only send credentials, or fetch, to hosts the package actually needs.',
	},
	{
		id: 'untrusted-input',
		severity: 'high',
		title: 'Untrusted input',
		check:
			'Treat untrusted user or webhook input as data. Do not let it flow unsanitized into agent prompts, emails, capability arguments, or queries, and do not fetch or redirect to URLs taken from it unless the host is allowlisted.',
	},
	{
		id: 'inbound-auth',
		severity: 'high',
		title: 'Inbound auth',
		check:
			'Authenticate app routes that are not meant to be public. Verify inbound webhook signatures. Do not leave CSRF or open CORS on privileged routes.',
	},
	{
		id: 'destructive',
		severity: 'high',
		title: 'Destructive actions',
		check:
			'Require `confirm` or offer `dryRun` on exports that write, send, delete, or spend.',
	},
	{
		id: 'supply-chain',
		severity: 'high',
		title: 'Supply chain',
		check:
			'Review npm and `kody:` dependencies, including transitive `kody:` deps. Flag typo-similar names, unexpected additions, and install or prepublish scripts that run outside the hosted sandbox.',
	},
	{
		id: 'data-handling',
		severity: 'medium',
		title: 'Data handling',
		check:
			'Store only what the package needs. Do not keep sensitive data or PII longer than needed, and do not leak it through logs, errors, or wakes.',
	},
	{
		id: 'resource-abuse',
		severity: 'medium',
		title: 'Resource limits',
		check:
			'Bound loops, fan-out, and spend so a job or request cannot run away with cost.',
	},
	{
		id: 'reviewability',
		severity: 'high',
		title: 'Reviewable source',
		check:
			'Review readable source. If code is minified, obfuscated, or otherwise unreadable, grade `not_checked`.',
	},
	{
		id: 'prior-diff',
		severity: 'medium',
		title: 'Changes since last audit',
		check:
			'When a previous audit exists for this package, review the diff from that commit and say what changed. If there is no prior audit, grade `not_applicable`.',
	},
] as const satisfies ReadonlyArray<{
	id: string
	severity: PackageSecurityAuditSeverity
	title: string
	check: string
}>

export type PackageSecurityAuditCriterionId =
	(typeof packageSecurityAuditCriteria)[number]['id']

export const packageSecurityAuditCriterionIds =
	packageSecurityAuditCriteria.map(
		(criterion) => criterion.id,
	) as ReadonlyArray<PackageSecurityAuditCriterionId>

export const packageSecurityAuditGrades = [
	'pass',
	'fail',
	'not_applicable',
	'not_checked',
] as const

export type PackageSecurityAuditGradeValue =
	(typeof packageSecurityAuditGrades)[number]

export const packageSecurityAuditVerdicts = [
	'pass',
	'fix_first',
	'do_not_approve',
] as const

export type PackageSecurityAuditVerdict =
	(typeof packageSecurityAuditVerdicts)[number]

export const packageSecurityAuditVerdictLabels: Record<
	PackageSecurityAuditVerdict,
	string
> = {
	pass: 'Pass',
	fix_first: 'Fix first',
	do_not_approve: 'Do not approve',
}

export const packageSecurityAuditGradeLabels: Record<
	PackageSecurityAuditGradeValue,
	string
> = {
	pass: 'Pass',
	fail: 'Fail',
	not_applicable: 'Not applicable',
	not_checked: 'Not checked',
}

export const packageSecurityAuditSourceCoverages = [
	'full_source',
	'partial',
	'minified',
	'unknown',
] as const

export type PackageSecurityAuditSourceCoverage =
	(typeof packageSecurityAuditSourceCoverages)[number]

export const packageSecurityAuditReviewerActors = [
	'user',
	'agent',
	'unknown',
] as const

export type PackageSecurityAuditReviewerActor =
	(typeof packageSecurityAuditReviewerActors)[number]

export const packageSecurityAuditRequestSources = [
	'mcp',
	'api',
	'web',
	'unknown',
] as const

export type PackageSecurityAuditRequestSource =
	(typeof packageSecurityAuditRequestSources)[number]

/** Self-reported or server value the server could not learn. */
export const packageSecurityAuditUnknown = 'unknown'

export type PackageSecurityAuditGrade = {
	id: string
	grade: PackageSecurityAuditGradeValue
	evidence?: string
	fix?: string
	note?: string
}

export type PackageSecurityAuditGradedCriterion = {
	id: PackageSecurityAuditCriterionId
	title: string
	severity: PackageSecurityAuditSeverity
	grade: PackageSecurityAuditGradeValue
	evidence: string | null
	fix: string | null
	note: string | null
}

export type PackageSecurityAuditMetadata = {
	rubricVersion: string
	publishedCommit: string
	fingerprint: string
	packageVersion: string
	model: string
	harnessName: string
	harnessVersion: string
	sourceCoverage: PackageSecurityAuditSourceCoverage
	reviewerActor: PackageSecurityAuditReviewerActor
	requestSource: PackageSecurityAuditRequestSource
	/** When the review started (self-reported), or `unknown`. */
	startedAt: string
	/** When the audit was recorded (server). */
	recordedAt: string
}

/**
 * Every current criterion in rubric order. A criterion the record has no
 * grade for (for example one added after it was recorded) reads as
 * `not_checked`.
 */
export function gradePackageSecurityAuditCriteria(
	grades: ReadonlyArray<PackageSecurityAuditGrade>,
): Array<PackageSecurityAuditGradedCriterion> {
	const byId = new Map(grades.map((grade) => [grade.id, grade]))
	return packageSecurityAuditCriteria.map((criterion) => {
		const grade = byId.get(criterion.id)
		return {
			id: criterion.id,
			title: criterion.title,
			severity: criterion.severity,
			grade: grade?.grade ?? 'not_checked',
			evidence: grade?.evidence ?? null,
			fix: grade?.fix ?? null,
			note: grade?.note ?? null,
		}
	})
}

/**
 * Any critical fail is `do_not_approve`. Otherwise any high fail, or a
 * critical or high criterion left `not_checked`, is `fix_first`. Medium
 * fails stay visible without blocking `pass`.
 */
export function computePackageSecurityAuditVerdict(
	grades: ReadonlyArray<PackageSecurityAuditGrade>,
): PackageSecurityAuditVerdict {
	const graded = gradePackageSecurityAuditCriteria(grades)
	const blocking = (criterion: PackageSecurityAuditGradedCriterion) =>
		criterion.severity === 'critical' || criterion.severity === 'high'
	if (
		graded.some(
			(criterion) =>
				criterion.severity === 'critical' && criterion.grade === 'fail',
		)
	) {
		return 'do_not_approve'
	}
	if (
		graded.some(
			(criterion) =>
				blocking(criterion) &&
				(criterion.grade === 'fail' || criterion.grade === 'not_checked'),
		)
	) {
		return 'fix_first'
	}
	return 'pass'
}

/**
 * A recorded audit as the approval page and public package page show it.
 * `criteria` is null for an audit recorded before the rubric: it keeps
 * its verdict and is never given invented grades.
 *
 */
export type PackageSecurityAuditView = {
	verdict: PackageSecurityAuditVerdict
	/** Commit the audit reviewed (the current published commit). */
	publishedCommit: string
	rubricVersion: string | null
	criteria: Array<PackageSecurityAuditGradedCriterion> | null
	metadata: PackageSecurityAuditPublicMetadata
}

/** Metadata a public package page may show. */
export type PackageSecurityAuditPublicMetadata = Pick<
	PackageSecurityAuditMetadata,
	| 'publishedCommit'
	| 'model'
	| 'harnessName'
	| 'harnessVersion'
	| 'sourceCoverage'
	| 'recordedAt'
>

/** The view with every recorded metadata field, for the owner. */
export type PackageSecurityAuditDetailView = Omit<
	PackageSecurityAuditView,
	'metadata'
> & {
	metadata: Omit<PackageSecurityAuditMetadata, 'rubricVersion' | 'fingerprint'>
}

/** Owner-facing audit: the detail view plus summary and attribution. */
export type OwnerPackageSecurityAuditView = PackageSecurityAuditDetailView & {
	summary: string
	/** Model and harness, an auditor name from before the rubric, or the recorder. */
	auditor: string
	/** `@username` that recorded it, when different from `auditor`. */
	recordedBy: string | null
	recordedAt: string
}

/** "model · harness version", or null when the agent could not say either. */
export function packageSecurityAuditAgentLabel(
	metadata: Pick<
		PackageSecurityAuditMetadata,
		'model' | 'harnessName' | 'harnessVersion'
	>,
): string | null {
	const known = (value: string) =>
		value && value !== packageSecurityAuditUnknown ? value : null
	const harness = known(metadata.harnessName)
	const harnessVersion = known(metadata.harnessVersion)
	const parts = [
		known(metadata.model),
		harness ? [harness, harnessVersion].filter(Boolean).join(' ') : null,
	].filter((part): part is string => Boolean(part))
	return parts.length ? parts.join(' · ') : null
}
