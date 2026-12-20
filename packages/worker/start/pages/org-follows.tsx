import { css } from '@tokenami/css'
import { nativeDisclosureCss } from '#universal/styles/style-primitives.ts'
import { Badge } from '../components/badge.tsx'
import { Button } from '../components/button.tsx'
import {
	useIsMutating,
	useMutation,
	useQuery,
	useQueryClient,
} from '@tanstack/react-query'
import { useState } from 'react'
import { formatTimestampDate } from '../components/local-timestamp.tsx'
import {
	describeFollowEvents,
	describePausedFollow,
	followDeliveryNote,
	followPausedRetentionNote,
} from '#client/routes/follows-shared.ts'
import {
	followEventCopy,
	followSkipReasonCopy,
	followRecentUpdatesPerFollow,
	followRecentUpdatesRetentionDays,
	followUnhandledEvents,
	normalizeFollowEvents,
	type OrgFollowRow,
	type OrgFollowsLoaderData,
} from '#universal/follows.ts'
import { routes } from '#universal/routes.ts'

import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { resumeFollow, unfollowTarget } from '#start/server/follows'
import {
	followMutationOptions,
	orgFollowWarningsQuery,
	orgFollowUpdatesQuery,
} from '../follows-query.ts'
import { PageSection } from '../components/page-section.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { renderIcon } from '../components/icon.tsx'
import { SiteLink } from '../components/site-link.tsx'
import {
	FollowRecentUpdatesList,
	FollowUnhandledNotice,
} from '../components/follow-recent-updates.tsx'
import {
	AccountManagementMessage,
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
	IdValue,
	MetadataGrid,
	TimestampValue,
} from './account-management-components.tsx'

export function OrgFollowsPage({
	data,
	currentHref,
}: {
	data: OrgFollowsLoaderData
	currentHref: string
}) {
	const client = useQueryClient()
	const { actorKey } = useMatchedPageScope()
	const captureSubmitter = useSubmitterScope()
	const [message, setMessage] = useState<{
		text: string
		tone: 'info' | 'error'
	} | null>(null)
	const resume = useMutation(
		followMutationOptions(
			client,
			actorKey,
			(data: { orgSlug: string; id: string }) => resumeFollow({ data }),
		),
	)
	const unfollow = useMutation(
		followMutationOptions(
			client,
			actorKey,
			(data: { orgSlug: string; id: string }) => unfollowTarget({ data }),
		),
	)
	const mutationFilter = {
		mutationKey: ['follows', actorKey, 'write'],
		predicate: (mutation: { state: { variables?: unknown } }) => {
			const input = mutation.state.variables
			return Boolean(
				input &&
				typeof input === 'object' &&
				'orgSlug' in input &&
				input.orgSlug === data.orgSlug,
			)
		},
	}
	const busy = useIsMutating(mutationFilter) > 0
	const warnings = useQuery({
		...orgFollowWarningsQuery(actorKey, data.orgSlug),
		enabled: data.follows.length > 0,
	})
	const unhandledEvents = normalizeFollowEvents(
		data.follows.flatMap((follow) =>
			followUnhandledEvents(follow, warnings.data ?? []),
		),
	)
	function mutate(follow: OrgFollowRow, intent: 'unfollow' | 'resume') {
		if (client.isMutating(mutationFilter)) return
		const isCurrent = captureSubmitter()
		setMessage(null)
		const callbacks = {
			onError: (error: unknown) => {
				if (isCurrent())
					setMessage({
						text:
							error instanceof Error
								? error.message
								: 'Unable to update this follow.',
						tone: 'error',
					})
			},
		}
		if (intent === 'unfollow') {
			unfollow.mutate(
				{ orgSlug: data.orgSlug, id: follow.id },
				{
					...callbacks,
					onSuccess: () => {
						if (isCurrent())
							setMessage({ text: `Unfollowed ${follow.name}.`, tone: 'info' })
					},
				},
			)
		} else {
			resume.mutate(
				{ orgSlug: data.orgSlug, id: follow.id },
				{
					...callbacks,
					onSuccess: (accepted) => {
						if (!isCurrent()) return
						const active = accepted.follow?.status === 'active'
						setMessage({
							text: active
								? `Following ${follow.name} again.`
								: `${follow.name} is still paused.`,
							tone: active ? 'info' : 'error',
						})
					},
				},
			)
		}
	}
	return (
		<AccountManagementShell layout="list" currentHref={currentHref}>
			<AccountPageHeader
				entity="follows"
				title="Follows"
				description="Packages and repositories this workspace follows. Their new versions and pushes go to this workspace's package subscriptions, or to Recent updates when nothing handles them."
				currentHref={currentHref}
			/>
			{message ? (
				<AccountManagementMessage tone={message.tone}>
					{message.text}
				</AccountManagementMessage>
			) : null}
			<AccountManagementPanel title="Following" ariaLabel="Follows">
				<FollowUnhandledNotice events={unhandledEvents} where="below" />
				{data.follows.length === 0 ? (
					<p {...css(mutedCopyCss)} data-testid="org-follows-empty">
						Not following anything yet. Open a package or repository and choose
						Follow. Browse{' '}
						<SiteLink href={routes.community.href()}>Community</SiteLink> to
						find one.
					</p>
				) : (
					<ul {...css(listCss)} data-testid="org-follows">
						{data.follows.map((follow) => (
							<FollowRow
								key={follow.id}
								follow={follow}
								busy={busy}
								onUnfollow={() => mutate(follow, 'unfollow')}
								onResume={() => mutate(follow, 'resume')}
							/>
						))}
					</ul>
				)}
				<p {...noteProps}>
					{followDeliveryNote} {followPausedRetentionNote}
				</p>
			</AccountManagementPanel>
			<AccountManagementPanel
				title="Recent updates"
				ariaLabel="Recent updates"
				description={`New versions and pushes no package handled. Each follow keeps its latest ${followRecentUpdatesPerFollow} for ${followRecentUpdatesRetentionDays} days.`}
			>
				<PageSection
					query={orgFollowUpdatesQuery(actorKey, data.orgSlug)}
					label="Recent updates"
					minBlockSize="2rem"
					loadWhenVisible
					placeholder={<LoadingIndicator label="Loading recent updates" />}
				>
					{(updates) => (
						<FollowRecentUpdatesList
							updates={updates}
							showName
							emptyCopy="Nothing yet. Unhandled new versions and pushes from the things you follow show up here."
						/>
					)}
				</PageSection>
			</AccountManagementPanel>
		</AccountManagementShell>
	)
}

function FollowRow({
	follow,
	busy,
	onUnfollow,
	onResume,
}: {
	follow: OrgFollowRow
	busy: boolean
	onUnfollow(): void
	onResume(): void
}) {
	const [armed, setArmed] = useState(false)
	const paused = describePausedFollow(follow)
	const skipped = followSkipReasonCopy(follow.lastDeliverySkipReason)
	return (
		<li
			key={follow.id}
			data-testid="org-follow"
			data-follow-status={follow.status}
			{...css(rowItemCss)}
		>
			<div {...css(rowCss)}>
				<span aria-hidden="true" {...css(iconCss)}>
					{renderIcon(follow.status === 'paused' ? 'pause' : 'eye', {
						size: '1.25rem',
					})}
				</span>
				<span {...css(rowTextCss)}>
					<span {...css(rowNameLineCss)}>
						{follow.href ? (
							<SiteLink href={follow.href} className={rowNameClass}>
								{follow.name}
							</SiteLink>
						) : (
							<span className={rowNameClass}>{follow.name}</span>
						)}
						<Badge
							data-testid="org-follow-status"
							tone={follow.status === 'paused' ? 'neutral' : 'accent'}
						>
							{follow.status === 'paused' ? 'Paused' : 'Active'}
						</Badge>
					</span>
					<span {...css(rowDetailCss)}>
						{follow.kind === 'repo' ? 'Repository' : 'Package'} ·{' '}
						{describeFollowEvents(follow.events)}
					</span>
					{paused ? (
						<span data-testid="org-follow-paused" className={rowWarningClass}>
							{paused}
							{follow.deleteAt ? (
								<>
									{' '}
									It will be deleted on {formatTimestampDate(
										follow.deleteAt,
									)}{' '}
									unless access comes back and you resume it.
								</>
							) : null}
						</span>
					) : null}
					{skipped ? (
						<span data-testid="org-follow-skipped" className={rowWarningClass}>
							{skipped}
						</span>
					) : null}
				</span>
				<span {...css(rowActionsCss)}>
					{follow.status === 'paused' ? (
						<Button
							type="button"
							data-testid="org-follow-resume"
							disabled={busy}
							variant="secondary"
							onClick={onResume}
						>
							{renderIcon('play', { size: '1.05rem' })}
							Resume
						</Button>
					) : null}
					<Button
						type="button"
						data-testid="org-follow-unfollow"
						disabled={busy}
						variant="danger"
						onBlur={() => setArmed(false)}
						onClick={() => {
							if (!armed) {
								setArmed(true)
								return
							}
							setArmed(false)
							onUnfollow()
						}}
					>
						{renderIcon('close', { size: '1.05rem' })}
						{armed ? 'Confirm unfollow' : 'Unfollow'}
					</Button>
				</span>
			</div>
			<details
				{...css(nativeDisclosureCss, {
					'--padding-inline': spacing.md,
					'--padding-bottom': spacing.xs,
				})}
			>
				<summary>Details</summary>
				<div>
					<MetadataGrid
						items={[
							{
								label: 'Follow ID',
								value: <IdValue value={follow.id} label="follow ID" />,
							},
							{
								label: 'Following since',
								value: <TimestampValue value={follow.createdAt} />,
							},
							{
								label: 'Event topics',
								value: follow.events.length
									? follow.events
											.map((event) => followEventCopy[event].topic)
											.join(', ')
									: 'None',
							},
							...(follow.pausedAt
								? [
										{
											label: 'Paused',
											value: <TimestampValue value={follow.pausedAt} />,
										},
									]
								: []),
							...(follow.lastDeliverySkipAt
								? [
										{
											label: 'Last skipped delivery',
											value: (
												<TimestampValue value={follow.lastDeliverySkipAt} />
											),
										},
									]
								: []),
						]}
					/>
				</div>
			</details>
		</li>
	)
}

const mutedCopyCss = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--line-height': 1.5,
}

const noteProps = css(mutedCopyCss, { '--font-size': typography.fontSize.sm })

const listCss = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': spacing.sm,
}

const rowItemCss = {
	'--min-width': '0',
	'--display': 'grid',
	'--gap': spacing.xs,
	'--border-radius': radius.card,
	'--border': `1.5px solid ${colors.border}`,
	'--background-color': colors.surface,
}

const rowCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--flex-wrap': 'wrap',
	'--gap': spacing.md,
	'--min-width': '0',
	'--padding': `${spacing.md} ${spacing.md} 0`,
}

const rowTextCss = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--min-width': '0',
	'--flex': '1 1 16rem',
}

const rowNameLineCss = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--min-width': '0',
}

const [rowNameClass] = css.compose({
	'--font-weight': 650,
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	'--white-space': 'nowrap',
	'--color': 'var(--color_text)',
})()

const rowDetailCss = {
	'--font-size': typography.fontSize.sm,
	'--color': colors.textMuted,
}

const [rowWarningClass] = css.compose({
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text)',
	'--line-height': 1.45,
})()

const rowActionsCss = {
	'--display': 'flex',
	'--gap': spacing.sm,
	'--flex-wrap': 'wrap',
}

const iconCss = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--width': '2.75rem',
	'--height': '2.75rem',
	'--border-radius': radius.full,
	'--color': colors.textMuted,
	'--background-color': colors.background,
	'--flex-shrink': 0,
}
