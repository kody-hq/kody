/** @jsxImportSource @emotion/react */
import { useQuery } from '@tanstack/react-query'
import type { CSSObject } from '@emotion/react'
import type { PublishCommitChecksState as CommitChecksState } from '#client/routes/publish-commit-check-state.ts'
import type { AccountPackagePublishCheckPayload } from '#universal/loader-data.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
export type PublishCommitChecksState = CommitChecksState

type CheckPublishCommit = (input: {
	data: { packageId: string; commit: string; mergeRequestId?: string }
}) => Promise<AccountPackagePublishCheckPayload>

/**
 * Run the authoring publish checks for the commit this page would promote.
 * `commit: null` (nothing to publish, or already promoted) skips the run.
 */
export function usePublishCommitChecks(input: {
	packageId: string
	commit: string | null
	check: CheckPublishCommit
	mergeRequestId?: string
	observeOnly?: boolean
}): PublishCommitChecksState {
	const { packageId, commit, check, mergeRequestId, observeOnly } = input
	const attempt = useQuery({
		queryKey: ['publish-commit-checks', packageId, commit],
		queryFn: async (): Promise<
			Exclude<PublishCommitChecksState, { status: 'idle' | 'running' }>
		> => {
			try {
				const result = await check({
					data: { packageId, commit: commit!, mergeRequestId },
				})
				if (!result.ok) return { status: 'unavailable', error: result.error }
				if (result.checksOk) return { status: 'passed' }
				return { status: 'failed', failedChecks: result.failedChecks }
			} catch (error) {
				return {
					status: 'unavailable',
					error: error instanceof Error ? error.message : String(error),
				}
			}
		},
		enabled: Boolean(commit) && !observeOnly,
		staleTime: Infinity,
		gcTime: 5 * 60_000,
		retry: false,
		refetchOnMount: 'always',
		refetchOnWindowFocus: false,
	})
	if (!commit) return { status: 'idle' }
	if (attempt.fetchStatus === 'fetching') return { status: 'running' }
	if (observeOnly && attempt.fetchStatus === 'idle' && !attempt.data) {
		return { status: 'idle' }
	}
	return attempt.data ?? { status: 'running' }
}

export function PublishChecksPanel(props: {
	state: PublishCommitChecksState
	locked: boolean
	action?: 'Merge' | 'Publish'
}) {
	if (
		props.locked &&
		props.state.status === 'unavailable' &&
		props.state.error.startsWith('This package is protected.')
	) {
		return (
			<p
				data-testid="approve-publish-checks-protected"
				role="status"
				css={{ margin: 0, color: colors.textMuted }}
			>
				Checks run on the merge result when you merge.
			</p>
		)
	}
	const { state } = props
	const action = props.action ?? 'Publish'
	switch (state.status) {
		case 'idle':
			return null
		case 'running':
			return (
				<p
					data-testid="approve-publish-checks-running"
					role="status"
					aria-live="polite"
					css={{ margin: 0, color: colors.textMuted }}
				>
					Running publish checks on this commit.{' '}
					{action === 'Merge'
						? 'Merge is unavailable while checks run.'
						: 'Publish turns on when they pass.'}
				</p>
			)
		case 'passed':
			return (
				<p
					data-testid="approve-publish-checks-passed"
					role="status"
					aria-live="polite"
					css={{ margin: 0, color: colors.textMuted }}
				>
					Publish checks passed for this commit.
				</p>
			)
		case 'unavailable':
			return (
				<p
					data-testid="approve-publish-checks-unavailable"
					role="status"
					css={{ ...noticeCss, borderColor: colors.warning }}
				>
					Could not run publish checks here: {state.error} {action} runs them
					again before anything is published.
				</p>
			)
		case 'failed':
			return (
				<section
					data-testid="approve-publish-checks-failed"
					role="alert"
					css={{ ...noticeCss, borderColor: colors.error }}
				>
					<h3 css={failedTitleCss}>Publish checks failed for this commit</h3>
					<p css={{ margin: 0, color: colors.text }}>
						{action === 'Merge'
							? 'Merge runs publish checks again on the merge result.'
							: 'This commit cannot be published, so Publish is off. Fix the package, push a new commit, and approve that one.'}
					</p>
					<ul css={failedListCss}>
						{state.failedChecks.map((check, index) => (
							<li key={`${check.kind}-${index}`}>
								<span css={kindCss}>{check.kind}</span>
								<pre css={messageCss}>{check.message}</pre>
							</li>
						))}
					</ul>
				</section>
			)
		default: {
			const exhaustive: never = state
			throw new Error(`Unknown publish check state: ${String(exhaustive)}`)
		}
	}
}

const noticeCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	margin: 0,
	padding: spacing.sm,
	borderRadius: '0.55rem',
	border: `1px solid ${colors.border}`,
	color: colors.text,
}

const failedTitleCss: CSSObject = {
	margin: 0,
	fontSize: typography.fontSize.base,
	fontWeight: typography.fontWeight.semibold,
	color: colors.error,
}

const failedListCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	margin: 0,
	padding: 0,
	listStyle: 'none',
}

const kindCss: CSSObject = {
	fontSize: typography.fontSize.xs,
	fontWeight: typography.fontWeight.semibold,
	textTransform: 'uppercase' as const,
	letterSpacing: '0.04em',
	color: colors.textMuted,
}

const messageCss: CSSObject = {
	margin: 0,
	padding: spacing.sm,
	overflowX: 'auto' as const,
	borderRadius: '0.45rem',
	border: `1px solid ${colors.border}`,
	backgroundColor: colors.background,
	font: `400 0.78rem/1.45 ${typography.fontFamilyMono}`,
	whiteSpace: 'pre-wrap' as const,
	color: colors.text,
}
