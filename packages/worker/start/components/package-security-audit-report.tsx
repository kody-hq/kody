import { css, type TokenamiProperties } from '@tokenami/css'
import type { ReactNode } from 'react'
import {
	packageSecurityAuditAgentLabel,
	packageSecurityAuditGradeLabels,
	packageSecurityAuditUnknown,
	packageSecurityAuditVerdictLabels,
	type PackageSecurityAuditGradeValue,
	type PackageSecurityAuditVerdict,
	type PackageSecurityAuditDetailView,
	type PackageSecurityAuditView,
} from '#universal/package-security-audit-rubric.ts'
import { colors, typography } from '#universal/styles/tokens.ts'
import { Badge, type BadgeProps } from './badge.tsx'
import { formatTimestampDate } from './local-timestamp.tsx'

const verdictTone: Record<
	PackageSecurityAuditVerdict,
	NonNullable<BadgeProps['tone']>
> = {
	pass: 'accent',
	fix_first: 'warning',
	do_not_approve: 'danger',
}

const gradeTone: Record<
	PackageSecurityAuditGradeValue,
	NonNullable<BadgeProps['tone']>
> = {
	pass: 'accent',
	fail: 'danger',
	not_applicable: 'neutral',
	not_checked: 'warning',
}

export function PackageSecurityAuditVerdictBadge({
	verdict,
}: {
	verdict: PackageSecurityAuditVerdict
}) {
	return (
		<Badge
			data-testid="package-security-audit-verdict"
			data-verdict={verdict}
			tone={verdictTone[verdict]}
		>
			{packageSecurityAuditVerdictLabels[verdict]}
		</Badge>
	)
}

function known(value: string) {
	return value === packageSecurityAuditUnknown ? 'Unknown' : value
}

function knownTime(value: string) {
	return value === packageSecurityAuditUnknown ||
		Number.isNaN(Date.parse(value))
		? 'Unknown'
		: new Date(value).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
}

const sourceCoverageLabels: Record<string, string> = {
	full_source: 'Full source',
	partial: 'Partial',
	minified: 'Minified',
	unknown: 'Unknown',
}

/**
 * Verdict, metadata, and the per-criterion grade table. A row opens to its
 * evidence and fix step. `detail` adds owner-only metadata (reviewer and
 * times); the public page leaves it off.
 */
export function PackageSecurityAuditReport({
	audit,
	detail = false,
}: {
	audit: PackageSecurityAuditView | PackageSecurityAuditDetailView
	detail?: boolean
}) {
	const { metadata } = audit
	const detailMetadata = detail && 'reviewerActor' in metadata ? metadata : null
	const rows: Array<[string, ReactNode]> = [
		[
			'Model and harness',
			packageSecurityAuditAgentLabel(metadata) ?? 'Unknown',
		],
		['Audited commit', audit.publishedCommit.slice(0, 12)],
		['Date', formatTimestampDate(metadata.recordedAt)],
		['Rubric', audit.rubricVersion ?? 'Before the rubric'],
		[
			'Source coverage',
			sourceCoverageLabels[metadata.sourceCoverage] ?? 'Unknown',
		],
		...(detailMetadata
			? ([
					['Package version', known(detailMetadata.packageVersion)],
					[
						'Reviewer',
						detailMetadata.reviewerActor === 'unknown'
							? detailMetadata.requestSource === 'unknown'
								? 'Unknown'
								: `Unknown (via ${detailMetadata.requestSource})`
							: detailMetadata.reviewerActor === 'agent'
								? 'Agent'
								: 'Person',
					],
					['Started', knownTime(detailMetadata.startedAt)],
					['Recorded', knownTime(detailMetadata.recordedAt)],
				] satisfies Array<[string, ReactNode]>)
			: []),
	]
	return (
		<div data-testid="package-security-audit-report" className={reportClass}>
			<dl
				data-testid="package-security-audit-metadata"
				className={metadataClass}
			>
				{rows.map(([label, value]) => (
					<div key={label} className={metadataRowClass}>
						<dt className={metadataLabelClass}>{label}</dt>
						<dd {...css(metadataValueCss)}>{value}</dd>
					</div>
				))}
			</dl>
			{audit.criteria ? (
				<ul
					data-testid="package-security-audit-criteria"
					className={criteriaClass}
				>
					{audit.criteria.map((criterion) => {
						const hasDetail = Boolean(
							criterion.evidence || criterion.fix || criterion.note,
						)
						const summary = (
							<>
								<span {...css(criterionTitleCss)}>{criterion.title}</span>
								<span {...css(criterionSeverityCss)}>{criterion.severity}</span>
								<Badge tone={gradeTone[criterion.grade]}>
									{packageSecurityAuditGradeLabels[criterion.grade]}
								</Badge>
							</>
						)
						return (
							<li
								key={criterion.id}
								data-testid="package-security-audit-criterion"
								data-criterion={criterion.id}
								data-grade={criterion.grade}
								className={criterionClass}
							>
								{hasDetail ? (
									<details>
										<summary className={criterionRowClass}>{summary}</summary>
										<dl className={criterionDetailClass}>
											{criterion.evidence ? (
												<>
													<dt className={metadataLabelClass}>Evidence</dt>
													<dd className={criterionDetailValueClass}>
														{criterion.evidence}
													</dd>
												</>
											) : null}
											{criterion.fix ? (
												<>
													<dt className={metadataLabelClass}>Fix</dt>
													<dd className={criterionDetailValueClass}>
														{criterion.fix}
													</dd>
												</>
											) : null}
											{criterion.note ? (
												<>
													<dt className={metadataLabelClass}>Note</dt>
													<dd className={criterionDetailValueClass}>
														{criterion.note}
													</dd>
												</>
											) : null}
										</dl>
									</details>
								) : (
									<div className={criterionRowClass}>{summary}</div>
								)}
							</li>
						)
					})}
				</ul>
			) : (
				<p data-testid="package-security-audit-legacy" className={legacyClass}>
					This audit predates the graded rubric, so it has no per-criterion
					grades.
				</p>
			)}
		</div>
	)
}

const [reportClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_md)',
	'--min-width': '0',
})()

const [metadataClass] = css.compose({
	'--margin': 0,
	'--display': 'grid',
	'--grid-template-columns': 'repeat(auto-fit, minmax(11rem, 1fr))',
	'--gap': 'var(--space_sm)',
})()

const [metadataRowClass] = css.compose({
	'--display': 'grid',
	'--gap': '0.1rem',
	'--min-width': '0',
})()

const [metadataLabelClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()

const metadataValueCss: TokenamiProperties = {
	'--margin': 0,
	'--overflow-wrap': 'anywhere',
}

const [criteriaClass] = css.compose({
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--border': '1px solid var(--color_border)',
	'--border-radius': 'var(--radius_md)',
	'--overflow': 'hidden',
})()

const [criterionClass] = css.compose({
	'--border-top': '1px solid var(--color_border)',
	'--{&:first-of-type}_border-top': 'none',
})()

const [criterionRowClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) auto auto',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--padding': 'var(--space_xs) var(--space_sm)',
	'--cursor': 'default',
	'--{details>&}_cursor': 'pointer',
})()

const criterionTitleCss: TokenamiProperties = {
	'--font-weight': typography.fontWeight.semibold,
	'--min-width': '0',
}

const criterionSeverityCss: TokenamiProperties = {
	'--color': colors.textMuted,
	'--font-size': typography.fontSize.sm,
}

const [criterionDetailClass] = css.compose({
	'--margin': 0,
	'--display': 'grid',
	'--gap': '0.1rem',
	'--padding': '0 var(--space_sm) var(--space_sm)',
})()

const [criterionDetailValueClass] = css.compose({
	'--margin': '0 0 var(--space_xs)',
	'--overflow-wrap': 'anywhere',
	'--white-space': 'pre-wrap',
})()

const [legacyClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
})()

/**
 * Public package page section for an internet-visible package. Shows the
 * verdict, grades, and public-safe metadata; never the owner prompt,
 * summary, or recorder.
 */
export function PublicPackageSecurityAuditSection({
	audit,
}: {
	audit: PackageSecurityAuditView
}) {
	return (
		<section
			data-testid="public-package-security-audit"
			aria-labelledby="public-package-security-audit-heading"
			className={publicSectionClass}
		>
			<div className={publicHeadingRowClass}>
				<h2
					id="public-package-security-audit-heading"
					className={publicHeadingClass}
				>
					Security audit
				</h2>
				<PackageSecurityAuditVerdictBadge verdict={audit.verdict} />
			</div>
			<p className={legacyClass}>
				{audit.criteria
					? "A review of this published version, graded against Kody's security rubric. Open a row for its evidence and fix."
					: 'A review of this published version, recorded before the graded rubric.'}
			</p>
			<PackageSecurityAuditReport audit={audit} />
		</section>
	)
}

const [publicSectionClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--padding': 'var(--space_md)',
	'--border-radius': 'var(--radius_md)',
	'--border': '1px solid var(--color_border)',
	'--background-color': 'var(--color_surface)',
	'--min-width': '0',
})()

const [publicHeadingRowClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
})()

const [publicHeadingClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_base)',
	'--font-weight': 'var(--weight_semibold)',
})()
