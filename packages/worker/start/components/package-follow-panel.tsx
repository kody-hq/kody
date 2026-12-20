import { css } from '@tokenami/css'
import { Button } from './button.tsx'
import { LoadingIndicator } from './loading-indicator.tsx'
import { createUiFeedback, type UiFeedback } from '#client/ui-feedback.ts'
import { useContext, useState, type ReactNode } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
	isNotFound,
	useLocation,
	useRouteContext,
} from '@tanstack/react-router'
import { followTarget, unfollowTarget } from '#start/server/follows'
import { packageFollowQuery, followMutationOptions } from '../follows-query.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { SiteLink } from './site-link.tsx'
import {
	FollowRecentUpdatesList,
	FollowUnhandledNotice,
} from './follow-recent-updates.tsx'
import { PackageFollowContext } from './package-follow-context.ts'
import {
	describeFollowEvents,
	describePausedFollow,
	followDeliveryNote,
	followEventOptions,
	followEventsToSubmit,
	initialFollowEventChoice,
} from '#client/routes/follows-shared.ts'
import {
	followSkipReasonCopy,
	followUnhandledEvents,
	normalizeFollowEvents,
	type FollowEvent,
	type PackageFollowStatePayload,
} from '#universal/follows.ts'
import {
	type PackageRepoFollowAction,
	PACKAGE_FOLLOW_PANEL_ID,
} from '#universal/package-repo-actions.ts'
import { orgResourcePath } from '#universal/org-pages.ts'
import { renderIcon } from './icon.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Select } from './input.tsx'
import { Checkbox } from './choice-controls.tsx'

export function PackageFollowProvider(props: {
	username: string
	kodyId: string
	follow: PackageRepoFollowAction | null
	children: ReactNode
}) {
	const { actorKey } = useRouteContext({ from: '__root__' })
	return (
		<FollowProvider
			key={`${actorKey}:${props.username}:${props.kodyId}`}
			{...props}
		/>
	)
}
export function PackageFollowPanel() {
	return useContext(PackageFollowContext)?.panel ?? null
}
function FollowProvider({
	username,
	kodyId,
	follow,
	children,
}: {
	username: string
	kodyId: string
	follow: PackageRepoFollowAction | null
	children: ReactNode
}) {
	const { actorKey } = useRouteContext({ from: '__root__' })
	const hash = useLocation({ select: (location) => location.hash })
	const capture = useSubmitterScope()
	const client = useQueryClient()
	const [panelChoice, setPanelChoice] = useState<{
		hash: string
		open: boolean
	} | null>(null)
	const open =
		panelChoice?.hash === hash
			? panelChoice.open
			: hash === 'follow' && Boolean(follow?.loggedIn)
	function setOpen(value: boolean | ((previous: boolean) => boolean)) {
		setPanelChoice({
			hash,
			open: typeof value === 'function' ? value(open) : value,
		})
	}
	const [selectedSlug, setSelectedSlug] = useState<string | null>(null)
	const [draft, setDraft] = useState<{
		slug: string
		events: Array<FollowEvent>
	} | null>(null)
	const [feedback, setFeedback] = useState<UiFeedback | null>(() =>
		createUiFeedback(null, 'info'),
	)
	const message = feedback?.message ?? null
	const messageTone = feedback?.tone ?? 'info'

	const [confirmed, setConfirmed] = useState(false)
	const read = useQuery({
		...packageFollowQuery(actorKey, { username, kodyId, kind: follow?.kind }),
		enabled: open && Boolean(follow?.loggedIn),
		retry: false,
	})
	const state = read.data
	const workspace =
		state?.workspaces.find((workspace) => workspace.slug === selectedSlug) ??
		state?.workspaces.find((workspace) => workspace.follow) ??
		state?.workspaces[0]
	const chosenEvents =
		state && workspace
			? draft && draft.slug === workspace.slug
				? draft.events
				: initialFollowEventChoice(state, workspace.follow)
			: []
	function setChosenEvents(
		update: (previous: Array<FollowEvent>) => Array<FollowEvent>,
	) {
		if (workspace)
			setDraft({ slug: workspace.slug, events: update(chosenEvents) })
	}
	function selectWorkspace(slug: string) {
		setSelectedSlug(slug)
		setDraft(null)
	}
	const following = state
		? state.workspaces.some((workspace) => workspace.follow !== null)
		: (follow?.following ?? false)
	const followMutation = useMutation(
		followMutationOptions(
			client,
			actorKey,
			(input: {
				orgSlug: string
				name: string
				kind: 'package' | 'repo'
				events?: Array<FollowEvent>
			}) => followTarget({ data: input }),
		),
	)
	const unfollowMutation = useMutation(
		followMutationOptions(
			client,
			actorKey,
			(input: { orgSlug: string; name: string; kind: 'package' | 'repo' }) =>
				unfollowTarget({ data: input }),
		),
	)
	const submitting = followMutation.isPending || unfollowMutation.isPending
	function toggle() {
		if (!open && read.isError) void read.refetch()
		setOpen((previous) => !previous)
	}
	async function submit(intent: 'follow' | 'unfollow') {
		if (!state || !workspace || submitting) return
		const isCurrent = capture()
		const submittedWorkspace = workspace
		const wasFollowing = workspace.follow !== null
		const { events } = followEventsToSubmit(
			state,
			workspace.follow,
			chosenEvents,
		)
		const input = {
			orgSlug: workspace.slug,
			name: state.target.name,
			kind: state.target.kind,
		}
		setFeedback(createUiFeedback(null))
		try {
			const payload =
				intent === 'follow'
					? await followMutation.mutateAsync({
							...input,
							...(events ? { events } : {}),
						})
					: await unfollowMutation.mutateAsync(input)
			if (!isCurrent()) return
			setDraft({
				slug: submittedWorkspace.slug,
				events: initialFollowEventChoice(state, payload.follow),
			})
			setConfirmed(false)
			setFeedback(
				createUiFeedback(
					intent === 'unfollow'
						? `Unfollowed in ${workspaceLabel(submittedWorkspace)}.`
						: payload.follow?.status === 'paused'
							? (describePausedFollow(payload.follow) ??
								'This follow is paused.')
							: `${wasFollowing ? 'Saved.' : 'Following.'} ${describeFollowEvents(payload.follow?.events ?? [])} go to ${workspaceLabel(submittedWorkspace)}.`,
					payload.follow?.status === 'paused' ? 'error' : 'info',
				),
			)
		} catch (error) {
			if (isCurrent()) {
				setFeedback(
					createUiFeedback(
						error instanceof Error
							? error.message
							: 'Unable to update this follow. Try again.',
						'error',
					),
				)
			}
		}
	}
	const panel =
		open && follow?.loggedIn ? (
			<section
				ref={focusPanel}
				id={PACKAGE_FOLLOW_PANEL_ID}
				tabIndex={-1}
				aria-labelledby="package-follow-title"
				data-testid="package-follow-panel"
				className={panelClass}
			>
				<div className={panelHeadClass}>
					<h2 id="package-follow-title" className={panelTitleClass}>
						{state ? `Follow ${state.target.name}` : 'Follow'}
					</h2>
					<Button
						type="button"
						aria-label="Close follow options"
						data-testid="package-follow-close"
						variant="secondary"
						onClick={() => setOpen(false)}
					>
						{renderIcon('close', { size: '1.05rem' })}
					</Button>
				</div>
				{read.isPending && !state ? (
					<LoadingIndicator label="Loading follow options…" />
				) : null}
				{read.isError ? (
					<p role="alert" {...css(errorCss)}>
						{isNotFound(read.error)
							? 'You can’t follow this. You need access to it first.'
							: 'Unable to load follow options. Close and try again.'}
					</p>
				) : null}
				{state && workspace ? renderPanelBody({ state, workspace }) : null}
				{state && !workspace ? (
					<p {...css(mutedCss)}>
						You need to be a member of a workspace to follow this.
					</p>
				) : null}
			</section>
		) : null
	return (
		<PackageFollowContext.Provider value={{ open, following, toggle, panel }}>
			{children}
		</PackageFollowContext.Provider>
	)
	function renderPanelBody(input: {
		state: PackageFollowStatePayload
		workspace: PackageFollowStatePayload['workspaces'][number]
	}) {
		const { state: current, workspace } = input
		const follow = workspace.follow
		const eventOptions = followEventOptions(current)
		const offerable = eventOptions.filter((option) => !option.disabledReason)
		const blocked = offerable.length === 0
		const paused = follow ? describePausedFollow(follow) : null
		const skipped = follow
			? followSkipReasonCopy(follow.lastDeliverySkipReason)
			: null
		const submission = followEventsToSubmit(current, follow, chosenEvents)
		const nothingChosen = !(submission.events ?? chosenEvents).some((event) =>
			offerable.some((option) => option.event === event),
		)
		const unchanged =
			follow?.status === 'active' && submission.events === undefined
		const primaryLabel = !follow
			? 'Follow'
			: follow.status === 'paused'
				? 'Resume'
				: 'Save'
		return (
			<>
				{current.workspaces.length > 1 ? (
					<label className={fieldClass}>
						<span className={labelClass}>Follow in</span>
						<Select
							data-testid="package-follow-workspace"
							disabled={submitting}
							value={workspace.slug}
							onChange={(event) => {
								selectWorkspace(event.currentTarget.value)
								setFeedback(createUiFeedback(null))
								setConfirmed(false)
							}}
						>
							{current.workspaces.map((option) => (
								<option key={option.slug} value={option.slug}>
									{workspaceOptionLabel(option)}
									{option.follow ? ' (following)' : ''}
								</option>
							))}
						</Select>
					</label>
				) : (
					<p {...css(mutedCss)}>Events go to {workspaceLabel(workspace)}.</p>
				)}
				<p data-testid="package-follow-status" {...css(statusCss)}>
					{follow
						? follow.status === 'paused'
							? paused
							: `Following. ${describeFollowEvents(follow.events)} go to this workspace.`
						: 'Not following in this workspace.'}
				</p>
				{skipped ? <p {...css(statusCss)}>{skipped}</p> : null}
				{follow ? (
					<FollowUnhandledNotice
						events={followUnhandledEvents(follow, workspace.unhandledEvents)}
						where="on the Follows page"
					/>
				) : null}
				{follow && workspace.recentUpdates.length > 0 ? (
					<div {...css(recentUpdatesCss)} data-testid="package-follow-recent">
						<span className={labelClass}>Recent updates</span>
						<FollowRecentUpdatesList
							updates={workspace.recentUpdates}
							showName={false}
							emptyCopy=""
						/>
					</div>
				) : null}
				<fieldset className={fieldsetClass}>
					<legend className={labelClass}>Send events for</legend>
					{eventOptions.map((option) => {
						const disabled = Boolean(option.disabledReason)
						const checked =
							chosenEvents.includes(option.event) &&
							(!disabled || submission.events === undefined)
						return (
							<label
								key={option.event}
								data-testid={`package-follow-event-${option.event}`}
								className={optionClass}
							>
								<Checkbox
									name="events"
									value={option.event}
									checked={checked}
									disabled={disabled || submitting}
									onChange={(event) => {
										const checked = event.currentTarget.checked
										setChosenEvents((previous) =>
											checked
												? normalizeFollowEvents([...previous, option.event])
												: previous.filter((item) => item !== option.event),
										)
									}}
								/>
								<span className={optionTextClass}>
									<span {...css(optionLabelCss)}>{option.label}</span>
									<span {...mutedSmallProps}>{option.description}</span>
									{option.disabledReason ? (
										<span
											data-testid={`package-follow-event-${option.event}-gated`}
											className={gatedClass}
										>
											{option.disabledReason}
										</span>
									) : null}
								</span>
							</label>
						)
					})}
				</fieldset>
				{blocked && !follow ? (
					<p data-testid="package-follow-blocked" {...css(statusCss)}>
						{current.target.kind === 'repo'
							? 'Repositories only send pushes, so you can’t follow this one until you have read access.'
							: 'There is nothing you can follow here yet.'}
					</p>
				) : null}
				<div className={actionsClass}>
					<Button
						type="button"
						data-testid="package-follow-submit"
						disabled={
							submitting || blocked || nothingChosen || Boolean(unchanged)
						}
						variant="primary"
						onClick={() => void submit('follow')}
					>
						{renderIcon(follow ? 'check' : 'eye', { size: '1.05rem' })}
						{submitting ? 'Saving…' : primaryLabel}
					</Button>
					{follow ? (
						<Button
							type="button"
							data-testid="package-follow-unfollow"
							disabled={submitting}
							variant="danger"
							onBlur={() => setConfirmed(false)}
							onClick={() =>
								confirmed ? void submit('unfollow') : setConfirmed(true)
							}
						>
							{renderIcon('close', { size: '1.05rem' })}
							{confirmed ? 'Confirm unfollow' : 'Unfollow'}
						</Button>
					) : null}
				</div>
				{nothingChosen && !blocked ? (
					<p data-testid="package-follow-choose" {...mutedSmallProps}>
						{chosenEvents.length > 0
							? 'Nothing checked here can reach this workspace without read access. Choose another event, or unfollow.'
							: 'Choose at least one. To stop everything, unfollow.'}
					</p>
				) : null}
				{submission.dropsGated && !nothingChosen ? (
					<p data-testid="package-follow-drops-gated" className={gatedClass}>
						Saving turns off pushes for this workspace. Pushes need read access,
						which you don’t have.
					</p>
				) : null}
				{message ? (
					<p
						data-testid="package-follow-message"
						role={messageTone === 'error' ? 'alert' : 'status'}
						{...css(messageTone === 'error' ? errorCss : statusCss)}
					>
						{message}
					</p>
				) : null}
				<p {...mutedSmallProps}>
					{followDeliveryNote}{' '}
					<SiteLink
						href={orgResourcePath(workspace.slug, 'follows')}
						data-testid="package-follow-manage"
					>
						Manage follows
					</SiteLink>
				</p>
			</>
		)
	}
}

type WorkspaceName = {
	slug: string
	displayName: string | null
	personal: boolean
}

function workspaceLabel(workspace: WorkspaceName) {
	if (workspace.personal) return 'your personal workspace'
	return workspace.displayName?.trim() || workspace.slug
}

function workspaceOptionLabel(workspace: WorkspaceName) {
	if (workspace.personal) return 'Personal workspace'
	return workspaceLabel(workspace)
}

const [panelClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_md)',
	'--padding': 'var(--space_lg)',
	'--border-radius': 'var(--radius_card)',
	'--border': '1.5px solid var(--color_border)',
	'--background-color': 'var(--color_surface)',
	'--focus_outline': 'none',
	'--focus-visible_outline': '2px solid var(--color_primary)',
	'--focus-visible_outline-offset': '2px',
})()

const [panelHeadClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
})()

const [panelTitleClass] = css.compose({
	'--margin': 0,
	'--font-size': '1.05rem',
	'--font-weight': 700,
	'--letter-spacing': '-0.01em',
	'--overflow-wrap': 'anywhere',
})()

const mutedCss = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--line-height': 1.5,
}

const mutedSmallProps = css(mutedCss, { '--font-size': typography.fontSize.sm })

const statusCss = {
	'--margin': 0,
	'--color': colors.text,
	'--line-height': 1.5,
}

const recentUpdatesCss = { '--display': 'grid', '--gap': spacing.xs }

const errorCss = {
	'--margin': 0,
	'--color': colors.error,
	'--line-height': 1.5,
}

const [gatedClass] = css.compose({
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_warning-text)',
	'--line-height': 1.45,
})()

const [fieldClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--max-width': '24rem',
})()

const [labelClass] = css.compose({
	'--color': 'var(--color_text)',
	'--font-weight': 'var(--weight_medium)',
	'--font-size': 'var(--size_sm)',
	'--padding': 0,
})()

const [fieldsetClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--margin': 0,
	'--padding': 0,
	'--border': 'none',
	'--min-width': '0',
})()

const [optionClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'flex-start',
	'--gap': 'var(--space_sm)',
	'--cursor': 'pointer',
	'--{&_input}_margin-top': 'var(--space_xs)',
	'--{&:has(input:disabled)}_cursor': 'not-allowed',
})()

const [optionTextClass] = css.compose({
	'--display': 'grid',
	'--gap': '0.1rem',
	'--min-width': '0',
})()

const optionLabelCss = { '--font-weight': 650 }

const [actionsClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_sm)',
})()

function focusPanel(node: HTMLElement | null) {
	node?.focus()
}
