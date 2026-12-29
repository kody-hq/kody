/** @jsxImportSource @emotion/react */
import {
	RecordBackLink,
	recordHref,
	useReturnToList,
} from './record-navigation.tsx'
import { recordBodyCss } from './record-table.tsx'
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
	mq,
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
import { TextLink } from '../components/text-link.tsx'
import {
	FollowRecentUpdatesList,
	FollowUnhandledNotice,
} from '../components/follow-recent-updates.tsx'
import {
	AccountManagementStatusToast,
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
	const selectedId = new URL(
		currentHref,
		'https://kody.local',
	).searchParams.get('follow')
	const listHref = recordHref(currentHref, 'follow', null)
	const returnToList = useReturnToList()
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
		enabled: selectedId === null && data.follows.length > 0,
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
						if (!isCurrent()) return
						setMessage({ text: `Unfollowed ${follow.name}.`, tone: 'info' })
						if (selectedId === follow.id) void returnToList(listHref)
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
	const feedback = (
		<AccountManagementStatusToast
			tone={message?.tone}
			onDismiss={() => setMessage(null)}
		>
			{message?.text}
		</AccountManagementStatusToast>
	)
	if (selectedId !== null) {
		const follow = data.follows.find((item) => item.id === selectedId)
		return (
			<AccountManagementShell layout="detail" currentHref={currentHref}>
				<RecordBackLink href={listHref}>Back to follows</RecordBackLink>
				{feedback}
				{follow ? (
					<FollowDetails
						key={follow.id}
						follow={follow}
						busy={busy}
						onUnfollow={() => mutate(follow, 'unfollow')}
						onResume={() => mutate(follow, 'resume')}
					/>
				) : (
					<h1>Follow not found</h1>
				)}
			</AccountManagementShell>
		)
	}
	return (
		<AccountManagementShell layout="list" currentHref={currentHref}>
			<AccountPageHeader
				entity="follows"
				title="Follows"
				currentHref={currentHref}
			/>
			{feedback}
			<AccountManagementPanel ariaLabel="Follows">
				<FollowUnhandledNotice events={unhandledEvents} where="below" />
				{data.follows.length === 0 ? (
					<p css={mutedCopyCss} data-testid="org-follows-empty">
						Not following anything yet. Open a package or repository and choose
						Follow. Browse{' '}
						<TextLink href={routes.community.href()}>Community</TextLink> to
						find one.
					</p>
				) : (
					<ul css={listCss} data-testid="org-follows">
						{data.follows.map((follow) => (
							<FollowRow
								href={recordHref(currentHref, 'follow', follow.id)}
								key={follow.id}
								follow={follow}
								busy={busy}
								onUnfollow={() => mutate(follow, 'unfollow')}
								onResume={() => mutate(follow, 'resume')}
							/>
						))}
					</ul>
				)}
				{/* Limits only matter once something is followed. */}
				{data.follows.length > 0 ? (
					<p css={noteCss}>
						{followDeliveryNote} {followPausedRetentionNote}
					</p>
				) : null}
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

type FollowProps = {
	follow: OrgFollowRow
	busy: boolean
	onUnfollow(): void
	onResume(): void
}

function FollowRow({ href, ...props }: FollowProps & { href: string }) {
	const { follow } = props
	return (
		<li
			data-testid="org-follow"
			data-follow-status={follow.status}
			css={rowItemCss}
		>
			<div css={rowCss}>
				<span aria-hidden="true" css={iconCss}>
					{renderIcon(follow.status === 'paused' ? 'pause' : 'eye', {
						size: '1.25rem',
					})}
				</span>
				<span css={rowTextCss}>
					<span css={rowNameLineCss}>
						{follow.href ? (
							<SiteLink href={follow.href} css={rowNameCss}>
								{follow.name}
							</SiteLink>
						) : (
							<span css={rowNameCss}>{follow.name}</span>
						)}
						{follow.status === 'paused' ? (
							<Badge data-testid="org-follow-status">Paused</Badge>
						) : null}
					</span>
					<FollowStatus follow={follow} />
				</span>
				<TextLink
					href={href}
					resetScroll
					data-record-link
					aria-label={`Details for ${follow.name}`}
				>
					Details
				</TextLink>
				<FollowActions {...props} />
			</div>
		</li>
	)
}

function FollowStatus({ follow }: { follow: OrgFollowRow }) {
	const paused = describePausedFollow(follow)
	const skipped = followSkipReasonCopy(follow.lastDeliverySkipReason)
	return (
		<>
			<span css={rowDetailCss}>
				{follow.kind === 'repo' ? 'Repository' : 'Package'} ·{' '}
				{describeFollowEvents(follow.events)}
			</span>
			{paused ? (
				<span data-testid="org-follow-paused" css={rowWarningCss}>
					{paused}
					{follow.deleteAt ? (
						<>
							{' '}
							It will be deleted on {formatTimestampDate(follow.deleteAt)}{' '}
							unless access comes back and you resume it.
						</>
					) : null}
				</span>
			) : null}
			{skipped ? (
				<span data-testid="org-follow-skipped" css={rowWarningCss}>
					{skipped}
				</span>
			) : null}
		</>
	)
}

function FollowActions({ follow, busy, onUnfollow, onResume }: FollowProps) {
	const [armed, setArmed] = useState(false)
	return (
		<span css={rowActionsCss}>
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
	)
}

function FollowDetails(props: FollowProps) {
	const { follow } = props
	return (
		<div css={recordBodyCss}>
			<h1>{follow.name}</h1>
			<div css={rowTextCss}>
				<FollowStatus follow={follow} />
				{follow.href ? (
					<TextLink href={follow.href}>
						View {follow.kind === 'repo' ? 'repository' : 'package'}
					</TextLink>
				) : null}
			</div>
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
									value: <TimestampValue value={follow.lastDeliverySkipAt} />,
								},
							]
						: []),
				]}
			/>
			<FollowActions {...props} />
		</div>
	)
}

const mutedCopyCss = {
	margin: 0,
	color: colors.textMuted,
	lineHeight: 1.5,
}

const noteCss = {
	...mutedCopyCss,
	fontSize: typography.fontSize.sm,
}

const listCss = {
	listStyle: 'none',
	margin: 0,
	padding: 0,
	display: 'grid',
	gap: spacing.sm,
}

const rowItemCss = {
	minWidth: 0,
	display: 'grid',
	gap: spacing.xs,
	borderRadius: radius.card,
	border: `1.5px solid ${colors.border}`,
	backgroundColor: colors.surface,
}

const rowCss = {
	display: 'flex',
	alignItems: 'center',
	flexWrap: 'wrap' as const,
	gap: spacing.md,
	minWidth: 0,
	padding: spacing.md,
}

const rowTextCss = {
	display: 'grid',
	gap: spacing.xs,
	minWidth: 0,
	flex: '1 1 16rem',
}

const rowNameLineCss = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	minWidth: 0,
}

const rowNameCss = {
	fontWeight: 650,
	overflow: 'hidden',
	textOverflow: 'ellipsis',
	whiteSpace: 'nowrap' as const,
	color: colors.text,
}

const rowDetailCss = {
	fontSize: typography.fontSize.sm,
	color: colors.textMuted,
}

const rowWarningCss = {
	fontSize: typography.fontSize.sm,
	color: colors.text,
	lineHeight: 1.45,
}

const rowActionsCss = {
	display: 'flex',
	gap: spacing.sm,
	flexWrap: 'wrap' as const,
}

const iconCss = {
	[mq.mobile]: { display: 'none' },
	display: 'inline-flex',
	alignItems: 'center',
	justifyContent: 'center',
	width: '2.75rem',
	height: '2.75rem',
	borderRadius: radius.full,
	color: colors.textMuted,
	backgroundColor: colors.background,
	flexShrink: 0,
}
