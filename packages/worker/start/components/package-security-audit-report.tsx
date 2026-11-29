/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'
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
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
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
		<div data-testid="package-security-audit-report" css={reportCss}>
			<dl data-testid="package-security-audit-metadata" css={metadataCss}>
				{rows.map(([label, value]) => (
					<div key={label} css={metadataRowCss}>
						<dt css={metadataLabelCss}>{label}</dt>
						<dd css={metadataValueCss}>{value}</dd>
					</div>
				))}
			</dl>
			{audit.criteria ? (
				<ul data-testid="package-security-audit-criteria" css={criteriaCss}>
					{audit.criteria.map((criterion) => {
						const hasDetail = Boolean(
							criterion.evidence || criterion.fix || criterion.note,
						)
						const summary = (
							<>
								<span css={criterionTitleCss}>{criterion.title}</span>
								<span css={criterionSeverityCss}>{criterion.severity}</span>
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
								css={criterionCss}
							>
								{hasDetail ? (
									<details>
										<summary css={criterionRowCss}>{summary}</summary>
										<dl css={criterionDetailCss}>
											{criterion.evidence ? (
												<>
													<dt css={metadataLabelCss}>Evidence</dt>
													<dd css={criterionDetailValueCss}>
														{criterion.evidence}
													</dd>
												</>
											) : null}
											{criterion.fix ? (
												<>
													<dt css={metadataLabelCss}>Fix</dt>
													<dd css={criterionDetailValueCss}>{criterion.fix}</dd>
												</>
											) : null}
											{criterion.note ? (
												<>
													<dt css={metadataLabelCss}>Note</dt>
													<dd css={criterionDetailValueCss}>
														{criterion.note}
													</dd>
												</>
											) : null}
										</dl>
									</details>
								) : (
									<div css={criterionRowCss}>{summary}</div>
								)}
							</li>
						)
					})}
				</ul>
			) : (
				<p data-testid="package-security-audit-legacy" css={legacyCss}>
					This audit predates the graded rubric, so it has no per-criterion
					grades.
				</p>
			)}
		</div>
	)
}

const reportCss: CSSObject = { display: 'grid', gap: spacing.md, minWidth: 0 }

const metadataCss: CSSObject = {
	margin: 0,
	display: 'grid',
	gridTemplateColumns: 'repeat(auto-fit, minmax(11rem, 1fr))',
	gap: spacing.sm,
}

const metadataRowCss: CSSObject = {
	display: 'grid',
	gap: '0.1rem',
	minWidth: 0,
}

const metadataLabelCss: CSSObject = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}

const metadataValueCss: CSSObject = {
	margin: 0,
	overflowWrap: 'anywhere' as const,
}

const criteriaCss: CSSObject = {
	listStyle: 'none',
	margin: 0,
	padding: 0,
	display: 'grid',
	border: `1px solid ${colors.border}`,
	borderRadius: radius.md,
	overflow: 'hidden',
}

const criterionCss: CSSObject = {
	borderTop: `1px solid ${colors.border}`,
	'&:first-of-type': { borderTop: 'none' },
}

const criterionRowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) auto auto',
	alignItems: 'center',
	gap: spacing.sm,
	padding: `${spacing.xs} ${spacing.sm}`,
	cursor: 'default',
	'details > &': { cursor: 'pointer' },
}

const criterionTitleCss: CSSObject = {
	fontWeight: typography.fontWeight.semibold,
	minWidth: 0,
}

const criterionSeverityCss: CSSObject = {
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}

const criterionDetailCss: CSSObject = {
	margin: 0,
	display: 'grid',
	gap: '0.1rem',
	padding: `0 ${spacing.sm} ${spacing.sm}`,
}

const criterionDetailValueCss: CSSObject = {
	margin: `0 0 ${spacing.xs}`,
	overflowWrap: 'anywhere' as const,
	whiteSpace: 'pre-wrap' as const,
}

const legacyCss: CSSObject = { margin: 0, color: colors.textMuted }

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
			css={publicSectionCss}
		>
			<div css={publicHeadingRowCss}>
				<h2 id="public-package-security-audit-heading" css={publicHeadingCss}>
					Security audit
				</h2>
				<PackageSecurityAuditVerdictBadge verdict={audit.verdict} />
			</div>
			<p css={legacyCss}>
				{audit.criteria
					? "A review of this published version, graded against Kody's security rubric. Open a row for its evidence and fix."
					: 'A review of this published version, recorded before the graded rubric.'}
			</p>
			<PackageSecurityAuditReport audit={audit} />
		</section>
	)
}

const publicSectionCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	padding: spacing.md,
	borderRadius: radius.md,
	border: `1px solid ${colors.border}`,
	backgroundColor: colors.surface,
	minWidth: 0,
}

const publicHeadingRowCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	alignItems: 'center',
	gap: spacing.sm,
}

const publicHeadingCss: CSSObject = {
	margin: 0,
	fontSize: typography.fontSize.base,
	fontWeight: typography.fontWeight.semibold,
}
