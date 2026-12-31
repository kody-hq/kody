/** @jsxImportSource @emotion/react */
import { checkCoverage } from '#universal/package-check-coverage.ts'
import { buildsHref } from '#universal/builds.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { TextLink } from '../components/text-link.tsx'
import { formatTimestamp } from '../components/local-timestamp.tsx'
import { BuildArtifacts } from './build-artifacts.tsx'
import {
	checkResults,
	duration,
	phaseName,
	type BuildDetail,
	type BuildLine,
} from './build-pipeline.ts'
import { hairline, mono, muted, panel, row, StatusMark } from './build-ui.tsx'

// The log keeps every line. Previews stay short so long diagnostics don't
// bury the pipeline or repeat an entire compiler transcript in the page.
export function diagnosticPreview(message: string) {
	const preview = message.slice(0, 480).split(/\r?\n/, 3).join('\n')
	return preview.length < message.length ? preview + '…' : message
}

export function BuildEvidence({
	actorKey,
	orgSlug,
	detail,
	lines,
	lineLink,
}: {
	detail: BuildDetail
	orgSlug: string
	actorKey?: string | null
	lines: Array<BuildLine>
	lineLink: (n: number) => string
}) {
	const { result, attempts } = detail
	const checks = checkResults(detail)
	const failed = checks.filter((c) => !c.ok)
	const skipped = checks.filter((c) => checkCoverage(c) === 'skipped').length
	const deferred = checks.filter((c) => checkCoverage(c) === 'deferred').length
	const performed = checks.length - skipped - deferred
	const summary = [
		performed
			? (result?.checks?.length || !result?.failed_checks?.length) &&
				failed.length < performed
				? (failed.length ? performed - failed.length + ' of ' : '') +
					performed +
					(performed === 1 ? ' check passed' : ' checks passed')
				: failed.length +
					(failed.length === 1 ? ' failed check' : ' failed checks')
			: null,
		skipped ? skipped + ' skipped' : null,
		deferred ? deferred + ' deferred' : null,
	]
		.filter(Boolean)
		.join(' · ')
	const timings = Object.entries(result?.phase_timings ?? {}).filter(
		([name]) => name !== 'total_ms',
	)
	const longest = Math.max(1, ...timings.map(([, value]) => value))
	const dependents = result?.static_dependents
	const showAttempts = attempts.length > (detail.run.active ? 0 : 1)
	if (
		!checks.length &&
		!timings.length &&
		!showAttempts &&
		!dependents?.total &&
		!detail.canInspectArtifacts
	)
		return null
	return (
		<div
			css={{
				...panel,
				fontSize: typography.fontSize.sm,
				'& summary': {
					cursor: 'pointer',
					padding: spacing.sm,
					fontWeight: typography.fontWeight.medium,
				},
				'& details+details': { borderTop: hairline },
			}}
		>
			{checks.length ? (
				<details>
					<summary>{summary}</summary>
					{checks.map((check, i) => {
						const line = lines.find((l) => l.checkIndex === i)
						const outcome = checkCoverage(check)
						return (
							<div
								key={i}
								css={{ ...row, borderTop: hairline, padding: spacing.sm }}
							>
								<StatusMark
									state={outcome === 'deferred' ? 'skipped' : outcome}
								/>
								<strong>{phaseName(check.kind)}</strong>
								<span css={muted}>{outcome}</span>
								<span
									css={{
										...muted,
										flex: '1 1 180px',
										whiteSpace: 'pre-wrap',
										maxHeight: 96,
										overflow: 'auto',
									}}
								>
									{diagnosticPreview(check.message)}
								</span>
								{line ? (
									<TextLink href={lineLink(line.number)} resetScroll={false}>
										Line {line.number}
									</TextLink>
								) : null}
							</div>
						)
					})}
				</details>
			) : null}
			{timings.length ? (
				<details>
					<summary>Phase timings</summary>
					{timings.map(([key, ms]) => (
						<div
							key={key}
							css={{
								display: 'grid',
								gridTemplateColumns: 'minmax(0,min(38%,14em)) 1fr 5em',
								gap: spacing.sm,
								alignItems: 'center',
								padding: spacing.sm,
								borderTop: hairline,
							}}
						>
							<span>{phaseName(key.replace(/_ms$/, ''))}</span>
							<span
								css={{
									height: 6,
									width: (100 * ms) / longest + '%',
									background: colors.primary,
									borderRadius: radius.sm,
								}}
							/>
							<span css={{ ...mono, textAlign: 'right' }}>{duration(ms)}</span>
						</div>
					))}
				</details>
			) : null}
			{detail.canInspectArtifacts && detail.run.repo && detail.run.commit ? (
				<BuildArtifacts
					actorKey={actorKey}
					orgSlug={orgSlug}
					repo={detail.run.repo}
					commit={detail.run.commit}
					id={detail.run.id}
				/>
			) : null}
			{dependents?.total ? (
				<details>
					<summary>
						{dependents.total} dependent{' '}
						{dependents.total === 1 ? 'package' : 'packages'}
						{dependents.stale ? ' · ' + dependents.stale + ' out of date' : ''}
					</summary>
					{dependents.items.map((dep) => (
						<div
							key={dep.kody_id}
							css={{ ...row, padding: spacing.sm, borderTop: hairline }}
						>
							<TextLink href={buildsHref(orgSlug, { repo: dep.kody_id })}>
								{dep.name}
							</TextLink>
							<span
								css={{
									color: dep.stale ? colors.warningText : colors.textMuted,
								}}
							>
								{dep.stale ? 'Republish to update' : 'Up to date'}
							</span>
							<span css={muted}>
								{dep.artifact_count}{' '}
								{dep.artifact_count === 1 ? 'artifact' : 'artifacts'}
							</span>
							<span css={mono}>
								{dep.entrypoints.join(', ')}
								{dep.entrypoints_truncated ? '…' : ''}
							</span>
						</div>
					))}
					{dependents.truncated ? (
						<div css={{ ...muted, padding: spacing.sm }}>
							Showing {dependents.items.length} of {dependents.total}
						</div>
					) : null}
				</details>
			) : null}
			{showAttempts ? (
				<details>
					<summary>
						{attempts.length} {detail.run.active ? 'completed ' : ''}
						{attempts.length === 1 ? 'attempt' : 'attempts'}
					</summary>
					{attempts.map((attempt, i) => {
						const line = lines.find(
							(line) =>
								line.attemptId === attempt.id ||
								line.label === 'Attempt ' + (i + 1),
						)
						return (
							<div
								key={attempt.id}
								css={{ ...row, padding: spacing.sm, borderTop: hairline }}
							>
								<strong>Attempt {i + 1}</strong>
								{attempt.status} · {formatTimestamp(attempt.started)}
								{attempt.duration != null ? duration(attempt.duration) : null}
								{detail.run.active && attempt.error ? (
									<span css={mono}>{diagnosticPreview(attempt.error)}</span>
								) : null}
								{detail.run.active && !line && attempt.logs.length ? (
									<details css={{ flexBasis: '100%', minWidth: 0 }}>
										<summary>Attempt output</summary>
										<pre
											css={{
												...mono,
												margin: 0,
												maxHeight: 192,
												overflow: 'auto',
												whiteSpace: 'pre-wrap',
											}}
										>
											{attempt.logs
												.map((log) => log.level + '  ' + log.message)
												.join('\n')}
										</pre>
									</details>
								) : null}
								{line ? (
									<TextLink href={lineLink(line.number)} resetScroll={false}>
										View in log
									</TextLink>
								) : null}
							</div>
						)
					})}
				</details>
			) : null}
		</div>
	)
}
