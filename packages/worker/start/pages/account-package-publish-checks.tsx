import { css, type TokenamiProperties } from '@tokenami/css'
import { useQuery } from '@tanstack/react-query'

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
				{...css({ '--margin': 0, '--color': colors.textMuted })}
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
					{...css({ '--margin': 0, '--color': colors.textMuted })}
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
					{...css({ '--margin': 0, '--color': colors.textMuted })}
				>
					Publish checks passed for this commit.
				</p>
			)
		case 'unavailable':
			return (
				<p
					data-testid="approve-publish-checks-unavailable"
					role="status"
					{...css(noticeCss, { '--border-color': colors.warning })}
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
					{...css(noticeCss, { '--border-color': colors.error })}
				>
					<h3 {...css(failedTitleCss)}>
						Publish checks failed for this commit
					</h3>
					<p {...css({ '--margin': 0, '--color': colors.text })}>
						{action === 'Merge'
							? 'Merge runs publish checks again on the merge result.'
							: 'This commit cannot be published, so Publish is off. Fix the package, push a new commit, and approve that one.'}
					</p>
					<ul {...css(failedListCss)}>
						{state.failedChecks.map((check, index) => (
							<li key={`${check.kind}-${index}`}>
								<span className={kindClass}>{check.kind}</span>
								<pre className={messageClass}>{check.message}</pre>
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

const noticeCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--margin': 0,
	'--padding': spacing.sm,
	'--border-radius': '0.55rem',
	'--border': `1px solid ${colors.border}`,
	'--color': colors.text,
}

const failedTitleCss: TokenamiProperties = {
	'--margin': 0,
	'--font-size': typography.fontSize.base,
	'--font-weight': typography.fontWeight.semibold,
	'--color': colors.error,
}

const failedListCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
}

const [kindClass] = css.compose({
	'--font-size': 'var(--size_xs)',
	'--font-weight': 'var(--weight_semibold)',
	'--text-transform': 'uppercase',
	'--letter-spacing': '0.04em',
	'--color': 'var(--color_text-muted)',
})()

const [messageClass] = css.compose({
	'--margin': 0,
	'--padding': 'var(--space_sm)',
	'--overflow-x': 'auto',
	'--border-radius': '0.45rem',
	'--border': '1px solid var(--color_border)',
	'--background-color': 'var(--color_background)',
	'--font': '400 0.78rem/1.45 var(--font_mono)',
	'--white-space': 'pre-wrap',
	'--color': 'var(--color_text)',
})()
